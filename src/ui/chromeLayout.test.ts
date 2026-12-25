import { clampPopoverAboveAnchor } from './BuildStamp';
import { describe, expect, it } from 'vitest';
import {
  PHONE_LAYOUT_MAX_PX,
  TOAST_BOTTOM_PX,
  TOOLBAR_BLOCK_PX,
  avoidDesignBarTopOverlap,
  chromeInsets,
  computeFloatingRibbonClearance,
  dockedRibbonClearance,
  originClearsToolbar,
  publishDockedRibbonBottom,
  publishToolbarBottom,
  publishTopRightToolbarBottom,
  toolbarClearance,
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

  it('bumps both Browser and ViewCube when a floating Fusion ribbon spans top of tablet portrait', () => {
    const tabletFloating = computeFloatingRibbonClearance({
      rect: { left: 8, right: 792, top: 36, bottom: 118, width: 784, height: 82 },
      vw: 800,
    });
    expect(tabletFloating.toolbarBottom).toBe(126);
    expect(tabletFloating.topRightBottom).toBe(126);

    // Wide desktop centered ribbon clears both Browser (<220) and ViewCube (>vw-144)
    const wideDesktop = computeFloatingRibbonClearance({
      rect: { left: 320, right: 1120, top: 6, bottom: 88, width: 800, height: 82 },
      vw: 1440,
    });
    expect(wideDesktop.toolbarBottom).toBeNull();
    expect(wideDesktop.topRightBottom).toBeNull();

    // Bottom-docked floating ribbon clears both
    const bottomDocked = computeFloatingRibbonClearance({
      rect: { left: 8, right: 792, top: 900, bottom: 982, width: 784, height: 82 },
      vw: 800,
    });
    expect(bottomDocked.toolbarBottom).toBeNull();
    expect(bottomDocked.topRightBottom).toBeNull();

    publishDockedRibbonBottom(82);
    expect(dockedRibbonClearance()).toBe(82);
    publishToolbarBottom(122);
    expect(toolbarClearance(36)).toBe(122);
    publishDockedRibbonBottom(null);
    publishToolbarBottom(null);
    expect(dockedRibbonClearance()).toBe(0);
    expect(toolbarClearance(36)).toBe(36);
  });

  it('clamps the BuildStamp update popover inside narrow phone screens instead of overflowing left', () => {
    // On a 390px phone, the orange package icon sits near x=148..168 (left of version stamp)
    const phone = clampPopoverAboveAnchor({
      anchor: { left: 148, right: 168, top: 760 },
      popoverWidth: 196,
      vw: 390,
      vh: 844,
    });
    expect(phone.left).toBe(8);
    expect(phone.left + phone.width).toBeLessThanOrEqual(390 - 8);
    expect(phone.bottom).toBe(844 - 760 + 8);

    // On desktop, aligns right edge cleanly to the icon
    const desktop = clampPopoverAboveAnchor({
      anchor: { left: 1050, right: 1070, top: 740 },
      popoverWidth: 196,
      vw: 1280,
      vh: 800,
    });
    expect(desktop.left).toBe(1070 - 196);
    expect(desktop.width).toBe(196);
  });
});
