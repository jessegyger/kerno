import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = 'gcad:projection:v1';

/** The store reads storage at import time, so each case imports it fresh behind this stub. */
function stubStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
  });
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('camera projection setting', () => {
  it('opens isometric by default', async () => {
    stubStorage({});
    vi.resetModules();
    const mod = await import('./settingsStore');
    expect(mod.useSettingsStore.getState().projection).toBe('isometric');
  });

  it('remembers perspective for the next visit', async () => {
    const data = stubStorage({});
    vi.resetModules();
    const first = await import('./settingsStore');
    first.useSettingsStore.getState().setProjection('perspective');
    expect(data.get(KEY)).toBe('perspective');

    vi.resetModules();
    const again = await import('./settingsStore');
    expect(again.useSettingsStore.getState().projection).toBe('perspective');
  });

  it('reads anything that is not perspective back as isometric', async () => {
    stubStorage({ [KEY]: 'ortho-nonsense' });
    vi.resetModules();
    const mod = await import('./settingsStore');
    expect(mod.useSettingsStore.getState().projection).toBe('isometric');
  });
});

describe('touch keys local setting', () => {
  const TOUCH_KEY = 'gcad:touchKeys:v1';

  it('defaults to auto and stores overrides locally without syncing to cloud', async () => {
    const data = stubStorage({});
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const mod = await import('./settingsStore');
    expect(mod.useSettingsStore.getState().touchKeys).toBe('auto');

    mod.useSettingsStore.getState().setTouchKeys('on');
    expect(data.get(TOUCH_KEY)).toBe('on');
    expect(mod.useSettingsStore.getState().touchKeys).toBe('on');
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.resetModules();
    const reloaded = await import('./settingsStore');
    expect(reloaded.useSettingsStore.getState().touchKeys).toBe('on');

    reloaded.useSettingsStore.getState().setTouchKeys('off');
    expect(data.get(TOUCH_KEY)).toBe('off');
  });

  it('falls back to auto on unrecognized localStorage values', async () => {
    stubStorage({ [TOUCH_KEY]: 'invalid-value' });
    vi.resetModules();
    const mod = await import('./settingsStore');
    expect(mod.useSettingsStore.getState().touchKeys).toBe('auto');
  });
});

describe('touch shift local setting', () => {
  const SHIFT_KEY = 'gcad:touchShift:v1';

  it('defaults to auto and stores overrides locally without syncing to cloud', async () => {
    const data = stubStorage({});
    vi.resetModules();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const mod = await import('./settingsStore');
    expect(mod.useSettingsStore.getState().touchShift).toBe('auto');

    mod.useSettingsStore.getState().setTouchShift('off');
    expect(data.get(SHIFT_KEY)).toBe('off');
    expect(mod.useSettingsStore.getState().touchShift).toBe('off');
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.resetModules();
    const reloaded = await import('./settingsStore');
    expect(reloaded.useSettingsStore.getState().touchShift).toBe('off');

    reloaded.useSettingsStore.getState().setTouchShift('on');
    expect(data.get(SHIFT_KEY)).toBe('on');
  });
});


