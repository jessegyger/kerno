export type LocaleCode = 'en' | 'fr';

export type LocalePreference = 'auto' | LocaleCode;

export interface SupportedLocaleMeta {
  code: LocaleCode;
  /** Name displayed in that language (e.g. "Français"). */
  nativeName: string;
  /** Name in English (e.g. "French"). */
  englishName: string;
}

export const SUPPORTED_LOCALES: readonly SupportedLocaleMeta[] = [
  { code: 'en', nativeName: 'English', englishName: 'English' },
  { code: 'fr', nativeName: 'Français', englishName: 'French' },
] as const;

export type MessageVars = Record<string, string | number>;
