import { beforeEach, describe, expect, it } from 'vitest';
import {
  BRASS_TOKENS,
  DARK_TOKENS,
  KILN_GLOW_TOKENS,
  LIGHT_TOKENS,
  MILL_COOLANT_TOKENS,
  PRESET_TOKENS,
  THEME_PRESETS,
  THEME_TOKEN_META,
  VELLUM_TRACE_TOKENS,
  baseTokens,
  cssVar,
  cssVarName,
  isColorMode,
  resolveTokens,
  setLiveTokens,
  themeColor,
} from './theme';

describe('theme tokens', () => {
  beforeEach(() => {
    setLiveTokens({ ...DARK_TOKENS });
  });

  it('defines the same keys for every preset', () => {
    const ids = THEME_TOKEN_META.map((t) => t.id).sort();
    for (const [mode, tokens] of Object.entries(PRESET_TOKENS)) {
      expect(Object.keys(tokens).sort(), mode).toEqual(ids);
    }
    expect(THEME_PRESETS.map((p) => p.id).sort()).toEqual(Object.keys(PRESET_TOKENS).sort());
  });

  it('builds css var names', () => {
    expect(cssVarName('accent')).toBe('--gcad-accent');
    expect(cssVar('accent')).toBe('var(--gcad-accent)');
  });

  it('themeColor reads live tokens', () => {
    expect(themeColor('sketch-curve')).toBe(DARK_TOKENS['sketch-curve']);
    setLiveTokens(resolveTokens('light'));
    expect(themeColor('viewport-bg')).toBe(LIGHT_TOKENS['viewport-bg']);
    setLiveTokens(resolveTokens('brass'));
    expect(themeColor('solid-face')).toBe(BRASS_TOKENS['solid-face']);
    setLiveTokens(resolveTokens('kiln-glow'));
    expect(themeColor('accent')).toBe(KILN_GLOW_TOKENS.accent);
    setLiveTokens(resolveTokens('vellum-trace'));
    expect(themeColor('app-bg')).toBe(VELLUM_TRACE_TOKENS['app-bg']);
    setLiveTokens(resolveTokens('mill-coolant'));
    expect(themeColor('sketch-guide')).toBe(MILL_COOLANT_TOKENS['sketch-guide']);
  });

  it('resolveTokens merges overrides on the active preset base', () => {
    expect(resolveTokens('dark', { 'viewport-bg': '#000000' })['viewport-bg']).toBe('#000000');
    expect(resolveTokens('dark', { 'viewport-bg': '#000000' }).accent).toBe(DARK_TOKENS.accent);
    expect(baseTokens('light')['app-bg']).toBe(LIGHT_TOKENS['app-bg']);
    expect(baseTokens('brass')['viewport-bg']).toBe(BRASS_TOKENS['viewport-bg']);
    expect(baseTokens('kiln-glow').accent).toBe(KILN_GLOW_TOKENS.accent);
  });

  it('paints constraint highlights apart from the sketch curve and the sketch selection', () => {
    for (const [mode, tokens] of Object.entries(PRESET_TOKENS)) {
      expect(tokens['palette-constraints'], mode).not.toBe(tokens['sketch-curve']);
      expect(tokens['palette-constraints'], mode).not.toBe(tokens['sketch-highlight']);
      expect(tokens['palette-constraints'], mode).not.toBe(tokens.accent);
    }
  });

  it('isColorMode accepts known presets only', () => {
    expect(isColorMode('dark')).toBe(true);
    expect(isColorMode('brass')).toBe(true);
    expect(isColorMode('mill-coolant')).toBe(true);
    expect(isColorMode('ocean')).toBe(false);
    expect(isColorMode(null)).toBe(false);
  });
});
