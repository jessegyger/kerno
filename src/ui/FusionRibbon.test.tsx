import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { FusionRibbon, loadRibbonPos, RIBBON_POS_KEY } from './FusionRibbon';
import {
  exportFusionRibbonLayout,
  RIBBON_INLINE_ORDER_KEY,
  RIBBON_PINNED_KEY,
  RIBBON_TOPBAR_ORDER_KEY,
  RIBBON_TOPBAR_POS_KEY,
} from './fusionRibbonLayout';
import { DEFAULT_FUSION_RIBBON_STYLE, sanitizeFusionRibbonStyle, useToolbarStore } from './toolbarStore';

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
    useToolbarStore.getState().resetFusionRibbonStyle();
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

  it('sanitizes and applies Fusion Ribbon appearance options (labels, text size, spacing, opacity)', () => {
    expect(sanitizeFusionRibbonStyle(null)).toEqual(DEFAULT_FUSION_RIBBON_STYLE);
    expect(
      sanitizeFusionRibbonStyle({
        showLabels: false,
        labelSize: 99,
        iconSpacing: -5,
        opacity: -10,
        dropdownPlacement: 'topbar',
        inlineGrouped: true,
        topbarShowLabels: true,
        topbarFreeMove: true,
      }),
    ).toEqual({
      showLabels: false,
      labelSize: 24,
      iconSpacing: 0,
      opacity: 0,
      dropdownPlacement: 'topbar',
      inlineGrouped: true,
      topbarShowLabels: true,
      topbarFreeMove: true,
    });
    // Legacy inlineDropdowns: true migrates cleanly to dropdownPlacement: 'inline'
    expect(sanitizeFusionRibbonStyle({ inlineDropdowns: true }).dropdownPlacement).toBe('inline');

    installMockWindow();
    useToolbarStore.getState().setFusionRibbonStyle({
      showLabels: false,
      labelSize: 13,
      iconSpacing: 8,
      opacity: 60,
      dropdownPlacement: 'topbar',
      inlineGrouped: false,
      topbarShowLabels: true,
      topbarFreeMove: true,
    });
    expect(useToolbarStore.getState().fusionRibbonStyle).toEqual({
      showLabels: false,
      labelSize: 13,
      iconSpacing: 8,
      opacity: 60,
      dropdownPlacement: 'topbar',
      inlineGrouped: false,
      topbarShowLabels: true,
      topbarFreeMove: true,
    });
    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    expect(exported.fusionRibbonStyle).toEqual({
      showLabels: false,
      labelSize: 13,
      iconSpacing: 8,
      opacity: 60,
      dropdownPlacement: 'topbar',
      inlineGrouped: false,
      topbarShowLabels: true,
      topbarFreeMove: true,
    });
    useToolbarStore.getState().resetFusionRibbonStyle();
    expect(useToolbarStore.getState().fusionRibbonStyle).toEqual(DEFAULT_FUSION_RIBBON_STYLE);
  });

  it('round-trips full Fusion Ribbon layout through workspace JSON export/import and opt-in cloud profile', () => {
    installMockWindow({
      [RIBBON_POS_KEY]: JSON.stringify({ dock: 'top', x: 12, y: 8, centered: false, width: 620, dockedTop: true, locked: true }),
      [RIBBON_PINNED_KEY]: JSON.stringify({ 'solid-create': ['extrude', 'loft'] }),
      [RIBBON_INLINE_ORDER_KEY]: JSON.stringify({ solid: [{ kind: 'dropdown', groupId: 'solid-create' }, { kind: 'tool', toolId: 'extrude', groupId: 'solid-create' }] }),
      [RIBBON_TOPBAR_ORDER_KEY]: JSON.stringify({ solid: ['solid-modify', 'solid-create'] }),
      [RIBBON_TOPBAR_POS_KEY]: JSON.stringify({ 'solid-create': 0.25, 'solid-modify': 0.75 }),
    });

    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    expect(exported.fusionRibbonLayout).toEqual({
      pos: { dock: 'top', x: 12, y: 8, centered: false, width: 620, dockedTop: true, locked: true },
      pinned: { 'solid-create': ['extrude', 'loft'] },
      inlineOrder: { solid: [{ kind: 'dropdown', groupId: 'solid-create' }, { kind: 'tool', toolId: 'extrude', groupId: 'solid-create' }] },
      topbarOrder: { solid: ['solid-modify', 'solid-create'] },
      topbarPos: { 'solid-create': 0.25, 'solid-modify': 0.75 },
    });

    // Clear storage and restore via importWorkspaceProfile
    installMockWindow();
    const res = useToolbarStore.getState().importWorkspaceProfile(exported);
    expect(res.ok).toBe(true);
    expect(exportFusionRibbonLayout()).toEqual(exported.fusionRibbonLayout);
  });
});
