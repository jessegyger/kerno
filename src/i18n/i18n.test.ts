import { describe, expect, it } from 'vitest';
import { EN_MESSAGES, type I18nKey } from './en';
import { FR_MESSAGES } from './fr';
import { ES_MESSAGES } from './es';
import { DE_MESSAGES } from './de';
import { PT_MESSAGES } from './pt';
import { IT_MESSAGES } from './it';
import { NL_MESSAGES } from './nl';
import { PL_MESSAGES } from './pl';
import { CS_MESSAGES } from './cs';
import { SV_MESSAGES } from './sv';
import { RU_MESSAGES } from './ru';
import { TR_MESSAGES } from './tr';
import { JA_MESSAGES } from './ja';
import { KO_MESSAGES } from './ko';
import { ZH_MESSAGES } from './zh';
import { ZH_TW_MESSAGES } from './zhTW';
import {
  detectBrowserLocale,
  ensureLocaleLoaded,
  localizedToolSearchTerms,
  t,
  tDefaultName,
  tSection,
  tTool,
  useI18nStore,
} from './index';

function extractPlaceholders(str: string): string[] {
  return Array.from(str.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]!).sort();
}

describe('i18n dictionaries and runtime', () => {
  it('keeps 100% key and placeholder parity across all 16 languages', () => {
    const enKeys = Object.keys(EN_MESSAGES).sort();
    for (const [label, dict] of [
      ['French', FR_MESSAGES],
      ['Spanish', ES_MESSAGES],
      ['German', DE_MESSAGES],
      ['Portuguese', PT_MESSAGES],
      ['Italian', IT_MESSAGES],
      ['Dutch', NL_MESSAGES],
      ['Polish', PL_MESSAGES],
      ['Czech', CS_MESSAGES],
      ['Swedish', SV_MESSAGES],
      ['Russian', RU_MESSAGES],
      ['Turkish', TR_MESSAGES],
      ['Japanese', JA_MESSAGES],
      ['Korean', KO_MESSAGES],
      ['Chinese (Simplified)', ZH_MESSAGES],
      ['Chinese (Traditional)', ZH_TW_MESSAGES],
    ] as const) {
      const keys = Object.keys(dict).sort();
      expect(keys, `${label} key set mismatch`).toEqual(enKeys);

      for (const key of enKeys as I18nKey[]) {
        expect(dict[key].trim().length, `empty ${label} value for ${key}`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(dict[key]),
          `${label} placeholder mismatch for ${key}`,
        ).toEqual(extractPlaceholders(EN_MESSAGES[key]));
      }
    }
  });

  it('detects browser locales accurately with English fallback', () => {
    expect(detectBrowserLocale(['fr-FR', 'en-US'])).toBe('fr');
    expect(detectBrowserLocale(['fr-CA'])).toBe('fr');
    expect(detectBrowserLocale(['es-ES', 'en-US'])).toBe('es');
    expect(detectBrowserLocale(['es-MX'])).toBe('es');
    expect(detectBrowserLocale(['de-DE', 'fr'])).toBe('de');
    expect(detectBrowserLocale(['de-CH'])).toBe('de');
    expect(detectBrowserLocale(['pt-BR', 'en-US'])).toBe('pt');
    expect(detectBrowserLocale(['it-IT'])).toBe('it');
    expect(detectBrowserLocale(['nl-NL'])).toBe('nl');
    expect(detectBrowserLocale(['pl-PL'])).toBe('pl');
    expect(detectBrowserLocale(['cs-CZ'])).toBe('cs');
    expect(detectBrowserLocale(['sv-SE'])).toBe('sv');
    expect(detectBrowserLocale(['ru-RU'])).toBe('ru');
    expect(detectBrowserLocale(['tr-TR'])).toBe('tr');
    expect(detectBrowserLocale(['ja-JP'])).toBe('ja');
    expect(detectBrowserLocale(['ko-KR'])).toBe('ko');
    expect(detectBrowserLocale(['zh-CN', 'en-US'])).toBe('zh');
    expect(detectBrowserLocale(['zh-TW', 'en-US'])).toBe('zh-TW');
    expect(detectBrowserLocale(['zh-HK'])).toBe('zh-TW');
    expect(detectBrowserLocale(['zh-Hant-TW'])).toBe('zh-TW');
    expect(detectBrowserLocale(['en-GB'])).toBe('en');
    expect(detectBrowserLocale(['fi-FI'])).toBe('en');
    expect(detectBrowserLocale([])).toBe('en');
  });

  it('loads all non-English locales lazily with dual-language search terms', async () => {
    await ensureLocaleLoaded('fr');
    useI18nStore.getState().setPreference('fr');
    expect(useI18nStore.getState().locale).toBe('fr');
    expect(t('settings.title')).toBe('Paramètres Kerno');
    expect(t('settings.language.auto', { detected: 'Français' })).toBe('Auto (Français)');
    expect(tTool('fillet', 'Fillet')).toBe('Congé');
    expect(tTool('extrude', 'Extrude')).toBe('Extrusion');
    expect(tSection('Solid')).toBe('Solide');

    const filletTermsFr = localizedToolSearchTerms('fillet', 'fr');
    expect(filletTermsFr).toContain('congé');
    expect(filletTermsFr).toContain('conge');
    expect(filletTermsFr).toContain('arrondi');

    for (const [code, nativeName] of [
      ['es', 'Español'],
      ['de', 'Deutsch'],
      ['pt', 'Português'],
      ['it', 'Italiano'],
      ['nl', 'Nederlands'],
      ['pl', 'Polski'],
      ['cs', 'Čeština'],
      ['sv', 'Svenska'],
      ['ru', 'Русский'],
      ['tr', 'Türkçe'],
      ['ja', '日本語'],
      ['ko', '한국어'],
      ['zh', '简体中文'],
      ['zh-TW', '繁體中文'],
    ] as const) {
      await ensureLocaleLoaded(code);
      useI18nStore.getState().setPreference(code);
      expect(useI18nStore.getState().locale).toBe(code);
      expect(t('settings.language.auto', { detected: nativeName })).toContain(nativeName);
      expect(tTool('fillet', 'Fillet')).not.toBe('Fillet');
      expect(localizedToolSearchTerms('fillet', code).length).toBeGreaterThan(0);
    }

    // Display-only default name localization preserves custom user names
    expect(tDefaultName('Body1', 'fr')).toBe('Corps1');
    expect(tDefaultName('Sketch2', 'fr')).toBe('Esquisse2');
    expect(tDefaultName('Body1', 'de')).toBe('Körper1');
    expect(tDefaultName('Sketch1', 'ja')).toBe('スケッチ1');
    expect(tDefaultName('Body1', 'zh')).toBe('实体1');
    expect(tDefaultName('Base Flange', 'fr')).toBe('Base Flange');
    expect(tDefaultName('Body1', 'en')).toBe('Body1');

    // Reset back to English
    useI18nStore.getState().setPreference('en');
    expect(t('settings.title')).toBe('Kerno Settings');
    expect(tTool('fillet', 'Fillet')).toBe('Fillet');
  });
});
