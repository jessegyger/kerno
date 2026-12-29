import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { FusionRibbon, loadRibbonPos, RIBBON_POS_KEY } from './FusionRibbon';

function installMockWindow(initialStorage: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initialStorage));
  const mockLocalStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
  (globalThis as unknown as { window?: unknown }).window = {
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: mockLocalStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
  return store;
}

describe('FusionRibbon lock option', () => {
  const origWindow = (globalThis as unknown as { window?: unknown }).window;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      (globalThis as unknown as { window?: unknown }).window = origWindow;
    }
  });

  it('defaults locked to false and restores locked=true from localStorage', () => {
    installMockWindow();
    expect(loadRibbonPos().locked).toBe(false);

    installMockWindow({
      [RIBBON_POS_KEY]: JSON.stringify({ dock: 'top', x: 100, y: 12, centered: false, width: 640, locked: true }),
    });
    const loaded = loadRibbonPos();
    expect(loaded.locked).toBe(true);
    expect(loaded.width).toBe(640);
  });

  it('renders resize handles and enabled dock button when unlocked', () => {
    installMockWindow();
    const html = renderToStaticMarkup(<FusionRibbon />);
    expect(html).toContain('data-ribbon-locked="false"');
    expect(html).toContain('aria-label="Resize ribbon left edge"');
    expect(html).toContain('aria-label="Resize ribbon right edge"');
    expect(html).toContain('aria-label="Lock toolbar"');
    expect(html).toContain('title="Drag header to move ribbon (double-click to snap top-center)"');
  });

  it('hides resize handles, disables dock button, and marks dividers locked when locked', () => {
    installMockWindow({
      [RIBBON_POS_KEY]: JSON.stringify({ dock: 'top', x: 0, y: 0, centered: true, width: null, dockedTop: false, locked: true }),
    });
    const html = renderToStaticMarkup(<FusionRibbon />);
    expect(html).toContain('data-ribbon-locked="true"');
    expect(html).not.toContain('aria-label="Resize ribbon left edge"');
    expect(html).not.toContain('aria-label="Resize ribbon right edge"');
    expect(html).toContain('aria-label="Unlock toolbar"');
    expect(html).toContain('title="Toolbar is locked (right-click to unlock)"');
    expect(html).toContain('title="Unlock toolbar to change dock mode"');
  });
});
