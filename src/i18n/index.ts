import { create } from 'zustand';
import { EN_MESSAGES, type I18nKey, type TranslationDict } from './en';
import {
  SUPPORTED_LOCALES,
  type LocaleCode,
  type LocalePreference,
  type MessageVars,
} from './types';

export { SUPPORTED_LOCALES };
export type { I18nKey, LocaleCode, LocalePreference, MessageVars, TranslationDict };

const STORAGE_KEY = 'kerno.locale.v1';

interface LocaleBundle {
  messages: TranslationDict;
  aliases?: Record<string, readonly string[]>;
}

/**
 * Lazy-loaded non-English locale dictionaries.
 * To add a new language (e.g. Spanish `es` or German `de`), add one line here
 * and one entry to `SUPPORTED_LOCALES` in `src/i18n/types.ts`.
 */
const LOCALE_LOADERS: Partial<Record<LocaleCode, () => Promise<LocaleBundle>>> = {
  fr: () => import('./fr').then((m) => m.default),
  es: () => import('./es').then((m) => m.default),
  de: () => import('./de').then((m) => m.default),
  pt: () => import('./pt').then((m) => m.default),
  it: () => import('./it').then((m) => m.default),
  nl: () => import('./nl').then((m) => m.default),
  pl: () => import('./pl').then((m) => m.default),
  cs: () => import('./cs').then((m) => m.default),
  sv: () => import('./sv').then((m) => m.default),
  ru: () => import('./ru').then((m) => m.default),
  tr: () => import('./tr').then((m) => m.default),
  ja: () => import('./ja').then((m) => m.default),
  ko: () => import('./ko').then((m) => m.default),
  zh: () => import('./zh').then((m) => m.default),
  'zh-TW': () => import('./zhTW').then((m) => m.default),
};

const loadedBundles = new Map<LocaleCode, LocaleBundle>([
  ['en', { messages: EN_MESSAGES }],
]);
const pendingLoads = new Map<LocaleCode, Promise<void>>();

const SUPPORTED_CODES = new Set<string>(SUPPORTED_LOCALES.map((l) => l.code));

export function detectBrowserLocale(
  languages?: readonly string[] | null,
): LocaleCode {
  const candidates =
    languages ??
    (typeof navigator !== 'undefined'
      ? navigator.languages && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : []);
  for (const raw of candidates) {
    if (!raw) continue;
    const norm = raw.trim().toLowerCase().replace(/_/g, '-');
    if (norm === 'zh-tw' || norm === 'zh-hk' || norm === 'zh-mo' || norm.startsWith('zh-hant')) {
      return 'zh-TW';
    }
    const base = norm.split('-')[0] ?? '';
    if (SUPPORTED_CODES.has(base)) return base as LocaleCode;
  }
  return 'en';
}

function readStoredPreference(): LocalePreference {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'auto') return 'auto';
    if (raw && SUPPORTED_CODES.has(raw)) return raw as LocaleCode;
  } catch {
    // ignore storage errors
  }
  return 'auto';
}

function writeStoredPreference(pref: LocalePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // ignore storage errors
  }
}

function syncDocumentLang(code: LocaleCode): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = code;
  }
}

function resolveEffectiveLocale(pref: LocalePreference): LocaleCode {
  return pref === 'auto' ? detectBrowserLocale() : pref;
}

interface I18nState {
  preference: LocalePreference;
  locale: LocaleCode;
  /** Bumped whenever a lazy locale dictionary finishes loading so subscribers re-render. */
  bundleVersion: number;
  setPreference: (pref: LocalePreference) => void;
}

const initialPref = readStoredPreference();
const initialLocale = resolveEffectiveLocale(initialPref);
syncDocumentLang(initialLocale);

export const useI18nStore = create<I18nState>((set) => ({
  preference: initialPref,
  locale: initialLocale,
  bundleVersion: 0,
  setPreference: (pref) => {
    writeStoredPreference(pref);
    const nextLocale = resolveEffectiveLocale(pref);
    syncDocumentLang(nextLocale);
    set({ preference: pref, locale: nextLocale });
    void ensureLocaleLoaded(nextLocale);
  },
}));

export function ensureLocaleLoaded(code: LocaleCode): Promise<void> {
  if (loadedBundles.has(code)) return Promise.resolve();
  const existing = pendingLoads.get(code);
  if (existing) return existing;
  const loader = LOCALE_LOADERS[code];
  if (!loader) return Promise.resolve();
  const p = loader()
    .then((bundle) => {
      loadedBundles.set(code, bundle);
      useI18nStore.setState((s) => ({ bundleVersion: s.bundleVersion + 1 }));
    })
    .finally(() => {
      pendingLoads.delete(code);
    });
  pendingLoads.set(code, p);
  return p;
}

// Kick off lazy load immediately if the user's browser or saved pref is non-English.
if (initialLocale !== 'en') {
  void ensureLocaleLoaded(initialLocale);
}

function formatMessage(template: string, vars?: MessageVars): string {
  if (!vars) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
}

/** Translate a typed key in the current active locale (falls back cleanly to English). */
export function t(key: I18nKey, vars?: MessageVars, localeOverride?: LocaleCode): string {
  const code = localeOverride ?? useI18nStore.getState().locale;
  const dict = loadedBundles.get(code)?.messages ?? EN_MESSAGES;
  const raw = dict[key] ?? EN_MESSAGES[key] ?? key;
  return formatMessage(raw, vars);
}

/** React hook returning a reactive `t(key, vars?)` function that updates immediately on language switch. */
export function useT(): (key: I18nKey, vars?: MessageVars) => string {
  const locale = useI18nStore((s) => s.locale);
  // Subscribe to bundleVersion so lazy-loaded dictionaries trigger an immediate re-render.
  useI18nStore((s) => s.bundleVersion);
  return (key: I18nKey, vars?: MessageVars) => t(key, vars, locale);
}

export function useLocale(): LocaleCode {
  return useI18nStore((s) => s.locale);
}

/** Translate a registered tool's display name by `toolId`, falling back to its English label. */
export function tTool(
  toolId: string,
  fallbackLabel: string,
  options?: { short?: boolean; locale?: LocaleCode },
): string {
  const code = options?.locale ?? useI18nStore.getState().locale;
  const dict = loadedBundles.get(code)?.messages ?? EN_MESSAGES;
  if (options?.short) {
    const shortKey = `toolShort.${toolId}` as I18nKey;
    if (shortKey in dict) return dict[shortKey];
  }
  const key = `tool.${toolId}` as I18nKey;
  if (key in dict) return dict[key];
  return fallbackLabel;
}

/** Translate a toolbar/palette section name (e.g. `Solid` -> `Solide`). */
export function tSection(section: string, localeOverride?: LocaleCode): string {
  const code = localeOverride ?? useI18nStore.getState().locale;
  const dict = loadedBundles.get(code)?.messages ?? EN_MESSAGES;
  const key = `section.${section}` as I18nKey;
  return key in dict ? dict[key] : section;
}

/**
 * Returns extra localized search terms (translated label + accent-stripped label + localized
 * aliases) so S-menu search matches BOTH the active language and English tool names.
 */
export function localizedToolSearchTerms(
  toolId: string,
  localeOverride?: LocaleCode,
): string[] {
  const code = localeOverride ?? useI18nStore.getState().locale;
  if (code === 'en') return [];
  const bundle = loadedBundles.get(code);
  if (!bundle) return [];
  const out: string[] = [];
  const key = `tool.${toolId}` as I18nKey;
  const translated = bundle.messages[key];
  if (translated) {
    const lower = translated.toLowerCase();
    out.push(lower);
    const ascii = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (ascii !== lower) out.push(ascii);
  }
  const aliases = bundle.aliases?.[toolId];
  if (aliases) {
    for (const a of aliases) out.push(a.toLowerCase());
  }
  return out;
}

const DEFAULT_NAME_PREFIXES: readonly (readonly [string, I18nKey])[] = [
  ['Offset Plane', 'tool.offsetPlane'],
  ['Plane at Angle', 'tool.planeAtAngle'],
  ['Tangent Plane', 'tool.planeTangent'],
  ['Offset Face', 'tool.pushPull'],
  ['Split Body', 'tool.splitBody'],
  ['Midplane', 'tool.midplane'],
  ['Cylinder', 'tool.cylinder'],
  ['Extrude', 'tool.extrude'],
  ['Revolve', 'tool.revolve'],
  ['Chamfer', 'tool.chamfer3d'],
  ['Combine', 'tool.combine'],
  ['Pattern', 'chrA.browser.badgePattern'],
  ['Section', 'hud.common.section'],
  ['Sketch', 'palette.family.sketch'],
  ['Fillet', 'tool.fillet'],
  ['Thread', 'tool.thread'],
  ['Mirror', 'tool.mirror3d'],
  ['Sphere', 'tool.sphere'],
  ['Sweep', 'tool.sweep'],
  ['Shell', 'tool.shell'],
  ['Draft', 'tool.draft'],
  ['Scale', 'tool.scale'],
  ['Align', 'tool.align'],
  ['Torus', 'tool.torus'],
  ['Plane', 'hudB.prim.plane'],
  ['Body', 'hud.common.body'],
  ['Loft', 'tool.loft'],
  ['Pipe', 'tool.pipe'],
  ['Coil', 'tool.coil'],
  ['Hole', 'tool.hole'],
  ['Move', 'tool.move'],
  ['Text', 'tool.solidText'],
  ['Box', 'tool.box'],
];

/**
 * Display-only localization for generic default document names (`Body1`, `Sketch2`,
 * `Extrude1`, `Offset Plane1`, `Untitled`, etc.). Custom user-renamed names (e.g.
 * `Lid`, `Base Flange`) are returned verbatim, and stored `.krno` data is never mutated.
 */
export function tDefaultName(name: string, localeOverride?: LocaleCode): string {
  const code = localeOverride ?? useI18nStore.getState().locale;
  if (code === 'en' || !name) return name;
  if (name === 'Untitled') return t('chrA.designBar.untitled', undefined, code);
  for (const [prefix, key] of DEFAULT_NAME_PREFIXES) {
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (/^\s*\d+(?:\s*\(\d+\))?$/.test(rest)) {
      return `${t(key, undefined, code)}${rest}`;
    }
  }
  return name;
}
