export type LocaleCode =
  | 'en'
  | 'fr'
  | 'es'
  | 'de'
  | 'pt'
  | 'it'
  | 'nl'
  | 'pl'
  | 'cs'
  | 'sv'
  | 'ru'
  | 'tr'
  | 'ja'
  | 'ko'
  | 'zh'
  | 'zh-TW';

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
  { code: 'es', nativeName: 'Español', englishName: 'Spanish' },
  { code: 'de', nativeName: 'Deutsch', englishName: 'German' },
  { code: 'pt', nativeName: 'Português', englishName: 'Portuguese' },
  { code: 'it', nativeName: 'Italiano', englishName: 'Italian' },
  { code: 'nl', nativeName: 'Nederlands', englishName: 'Dutch' },
  { code: 'pl', nativeName: 'Polski', englishName: 'Polish' },
  { code: 'cs', nativeName: 'Čeština', englishName: 'Czech' },
  { code: 'sv', nativeName: 'Svenska', englishName: 'Swedish' },
  { code: 'ru', nativeName: 'Русский', englishName: 'Russian' },
  { code: 'tr', nativeName: 'Türkçe', englishName: 'Turkish' },
  { code: 'ja', nativeName: '日本語', englishName: 'Japanese' },
  { code: 'ko', nativeName: '한국어', englishName: 'Korean' },
  { code: 'zh', nativeName: '简体中文', englishName: 'Chinese (Simplified)' },
  { code: 'zh-TW', nativeName: '繁體中文', englishName: 'Chinese (Traditional)' },
] as const;

export type MessageVars = Record<string, string | number>;
