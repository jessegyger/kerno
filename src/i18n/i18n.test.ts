import { describe, expect, it } from 'vitest';
import { EN_MESSAGES, type I18nKey } from './en';
import { FR_MESSAGES } from './fr';
import {
  detectBrowserLocale,
  ensureLocaleLoaded,
  localizedToolSearchTerms,
  t,
  tSection,
  tTool,
  useI18nStore,
} from './index';

function extractPlaceholders(str: string): string[] {
  return Array.from(str.matchAll(/\{([a-zA-Z0-9_]+)\}/g), (m) => m[1]!).sort();
}

describe('i18n dictionaries and runtime', () => {
  it('keeps 100% key and placeholder parity between English and French', () => {
    const enKeys = Object.keys(EN_MESSAGES).sort();
    const frKeys = Object.keys(FR_MESSAGES).sort();
    expect(frKeys).toEqual(enKeys);

    for (const key of enKeys as I18nKey[]) {
      expect(FR_MESSAGES[key].trim().length, `empty French value for ${key}`).toBeGreaterThan(0);
      expect(
        extractPlaceholders(FR_MESSAGES[key]),
        `placeholder mismatch for ${key}`,
      ).toEqual(extractPlaceholders(EN_MESSAGES[key]));
    }
  });

  it('detects browser locales accurately with English fallback', () => {
    expect(detectBrowserLocale(['fr-FR', 'en-US'])).toBe('fr');
    expect(detectBrowserLocale(['fr-CA'])).toBe('fr');
    expect(detectBrowserLocale(['en-GB'])).toBe('en');
    expect(detectBrowserLocale(['de-DE', 'fr'])).toBe('fr');
    expect(detectBrowserLocale(['ja-JP'])).toBe('en');
    expect(detectBrowserLocale([])).toBe('en');
  });

  it('loads French lazily, translates tools/sections/vars, and provides dual-language search terms', async () => {
    await ensureLocaleLoaded('fr');
    useI18nStore.getState().setPreference('fr');
    expect(useI18nStore.getState().locale).toBe('fr');
    expect(t('settings.title')).toBe('Paramètres Kerno');
    expect(t('settings.language.auto', { detected: 'Français' })).toBe('Auto (Français)');
    expect(tTool('fillet', 'Fillet')).toBe('Congé');
    expect(tTool('extrude', 'Extrude')).toBe('Extrusion');
    expect(tSection('Solid')).toBe('Solide');

    const filletTerms = localizedToolSearchTerms('fillet', 'fr');
    expect(filletTerms).toContain('congé');
    expect(filletTerms).toContain('conge');
    expect(filletTerms).toContain('arrondi');

    // Reset back to English
    useI18nStore.getState().setPreference('en');
    expect(t('settings.title')).toBe('Kerno Settings');
    expect(tTool('fillet', 'Fillet')).toBe('Fillet');
  });
});
