import { describe, expect, it } from 'vitest';
import {
  PHONE_LAYOUT_MAX_PX,
  TOAST_BOTTOM_PX,
  TOOLBAR_BLOCK_PX,
  avoidDesignBarTopOverlap,
  chromeInsets,
  originClearsToolbar,
  publishTopRightToolbarBottom,
  topRightToolbarClearance,
} from './chromeLayout';

describe('phone chrome', () => {
  it('keeps the desktop toolbar, browser, and view cube where they are', () => {
    const chrome = chromeInsets(1280);
    expect(chrome.phone).toBe(false);
    expect(chrome.toolbarTop).toBe(6);
    expect(chrome.browserTop).toBe(36);
    expect(chrome.viewCubeMarginX).toBe(84);
    expect(chrome.viewCubeMarginY).toBe(82);
  });

  it('stacks the toolbar above the browser on a Pixel 7 width', () => {
    const chrome = chromeInsets(412);
    expect(chrome.phone).toBe(true);
    expect(chrome.browserTop).toBeGreaterThanOrEqual(chrome.toolbarTop + TOOLBAR_BLOCK_PX);
    expect(chrome.toolbarTop).toBeGreaterThan(chrome.designTop);
    // The view cube's top edge sits below the toolbar, not on it.
    expect(chrome.viewCubeMarginY - 28).toBeGreaterThan(chrome.toolbarTop + TOOLBAR_BLOCK_PX);
  });

  it('puts the world origin below the toolbar in a Pixel 7 viewport', () => {
    expect(originClearsToolbar(412, 915)).toBe(true);
    expect(originClearsToolbar(PHONE_LAYOUT_MAX_PX, 800)).toBe(true);
  });

  it('keeps the toast below the toolbar on a desktop window and a Pixel 7', () => {
    const toastHeight = 40;
    for (const [width, height] of [
      [1280, 800],
      [412, 915],
    ] as const) {
      const chrome = chromeInsets(width);
      const toastTop = height - TOAST_BOTTOM_PX - toastHeight;
      expect(toastTop).toBeGreaterThan(chrome.toolbarTop + TOOLBAR_BLOCK_PX);
    }
  });

  it('slides top toolbar right into the ViewCube zone before dropping below tabs and tracks clearance', () => {
    // Tablet landscape 1024px wide, tabs reach x=600, toolbar is 360px wide -> fits at 606..966 (top stays 6!)
    const shifted = avoidDesignBarTopOverlap({
      vw: 1024,
      measuredW: 360,
      topFloor: 6,
      idealLeft: 332,
      bounds: { right: 600, bottom: 32 },
    });
    expect(shifted.top).toBe(6);
    expect(shifted.left).toBe(606);

    // Only drops below tabs when tabs + toolbar exceed the full screen width
    const dropped = avoidDesignBarTopOverlap({
      vw: 1024,
      measuredW: 360,
      topFloor: 6,
      idealLeft: 332,
      bounds: { right: 700, bottom: 32 },
    });
    expect(dropped.top).toBe(36);

    publishTopRightToolbarBottom(54.2);
    expect(topRightToolbarClearance()).toBe(55);
    publishTopRightToolbarBottom(null);
    expect(topRightToolbarClearance()).toBe(0);
  });
});
