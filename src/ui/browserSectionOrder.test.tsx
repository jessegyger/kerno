import { describe, expect, it } from 'vitest';
import {
  loadBrowserBodiesFirst,
  saveBrowserBodiesFirst,
  shouldSwapBrowserSections,
} from './Browser';

describe('Browser swappable Sketches / Bodies section helpers', () => {
  it('defaults to Sketches first and persists Bodies-first preference in localStorage', () => {
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v);
          },
        },
      },
    });
    try {
      expect(loadBrowserBodiesFirst()).toBe(false);
      saveBrowserBodiesFirst(true);
      expect(loadBrowserBodiesFirst()).toBe(true);
      saveBrowserBodiesFirst(false);
      expect(loadBrowserBodiesFirst()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: prevWindow,
      });
    }
  });

  it('detects when dragging the bottom section above the top section or top below bottom', () => {
    // Dragging Bodies (second) up into Sketches (top: 120, bottom: 320)
    expect(
      shouldSwapBrowserSections({
        draggingFirst: false,
        pointerY: 325,
        otherRect: { top: 120, bottom: 320 },
      }),
    ).toBe(false);
    expect(
      shouldSwapBrowserSections({
        draggingFirst: false,
        pointerY: 310,
        otherRect: { top: 120, bottom: 320 },
      }),
    ).toBe(true);

    // Dragging Bodies (first) down into Sketches (top: 220, bottom: 420)
    expect(
      shouldSwapBrowserSections({
        draggingFirst: true,
        pointerY: 215,
        otherRect: { top: 220, bottom: 420 },
      }),
    ).toBe(false);
    expect(
      shouldSwapBrowserSections({
        draggingFirst: true,
        pointerY: 230,
        otherRect: { top: 220, bottom: 420 },
      }),
    ).toBe(true);
  });
});
