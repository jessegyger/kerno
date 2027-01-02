import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { usePluginStore } from '../plugins/registry';
import { registerSketchTool, unregisterSketchTool } from '../sketch/registry';
import { buildFusionRibbonGroups, FusionRibbon, loadRibbonPos, RIBBON_POS_KEY } from './FusionRibbon';
import {
  DEFAULT_HIDDEN_RIBBON_GROUPS,
  exportFusionRibbonLayout,
  loadHiddenGroups,
  RIBBON_HIDDEN_GROUPS_KEY,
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

  it('keeps native Draw tools on the Sketch tab even when Sketch plugins initialize first', async () => {
    installMockWindow();
    // Mirror real app startup: built-in plugins (including Sketch-category Slot) register
    // before native Draw tools are imported.
    usePluginStore.setState({ initialized: false, records: [] });
    await usePluginStore.getState().initPlugins();

    const tempIds = ['line', 'rectangle', 'circle', 'arc', 'trim', 'offset', 'dimension.distance'];
    registerSketchTool({ id: 'line', label: 'Line', shortcut: 'L', section: 'Draw', icon: null, start: () => {} });
    registerSketchTool({ id: 'rectangle', label: 'Rectangle', shortcut: 'R', section: 'Draw', icon: null, start: () => {} });
    registerSketchTool({ id: 'circle', label: 'Circle', shortcut: 'C', section: 'Draw', icon: null, start: () => {} });
    registerSketchTool({ id: 'arc', label: 'Arc', shortcut: 'A', section: 'Draw', icon: null, start: () => {} });
    registerSketchTool({ id: 'trim', label: 'Trim', shortcut: 'T', section: 'Draw', icon: null, start: () => {} });
    registerSketchTool({ id: 'offset', label: 'Offset', shortcut: 'O', section: 'Draw', icon: null, start: () => {} });
    registerSketchTool({
      id: 'dimension.distance',
      label: 'Distance',
      shortcut: 'D',
      section: 'Constraints',
      icon: null,
      start: () => {},
    });

    try {
      const { solidGroups, sketchGroups } = buildFusionRibbonGroups((key) => key);

      const solidSketch = solidGroups.find((g) => g.id === 'solid-sketch');
      expect(solidSketch?.pinned.map((t) => t.id)).toEqual(['line']);
      expect(solidSketch?.all.map((t) => t.id)).toEqual(
        expect.arrayContaining(['line', 'rectangle', 'circle', 'arc', 'trim', 'offset', 'sketch-slot']),
      );

      const sketchCreate = sketchGroups.find((g) => g.id === 'sketch-create');
      expect(sketchCreate?.pinned.map((t) => t.id)).toEqual([
        'line',
        'rectangle',
        'circle',
        'arc',
        'dimension.distance',
      ]);
      expect(sketchCreate?.all.map((t) => t.id)).toEqual(
        expect.arrayContaining([
          'line',
          'rectangle',
          'circle',
          'arc',
          'sketch-slot',
          'sketch-bolt-circle',
          'dimension.distance',
        ]),
      );

      const sketchModify = sketchGroups.find((g) => g.id === 'sketch-modify');
      expect(sketchModify?.pinned.map((t) => t.id)).toEqual(['trim', 'offset']);
      expect(sketchModify?.all.map((t) => t.id)).toEqual(['trim', 'offset']);
    } finally {
      for (const id of tempIds) unregisterSketchTool(id);
    }
  });

  it('exposes upper-right Plugins menu while hiding solid-plugins by default, supports category visibility toggles, and puts Print Orientation in Inspect', async () => {
    installMockWindow();
    usePluginStore.setState({ initialized: false, records: [] });
    await usePluginStore.getState().initPlugins();

    registerSketchTool({
      id: 'printOrientation',
      label: 'Print Orientation',
      section: 'Construction',
      icon: null,
      start: () => {},
    });
    registerSketchTool({
      id: 'offsetPlane',
      label: 'Offset Plane',
      section: 'Construction',
      icon: null,
      start: () => {},
    });

    try {
      expect(loadHiddenGroups()).toEqual(DEFAULT_HIDDEN_RIBBON_GROUPS);

      const { solidGroups, pluginTools } = buildFusionRibbonGroups((key) => key);
      expect(pluginTools.map((t) => t.id)).toContain('qr-code');
      expect(solidGroups.find((g) => g.id === 'solid-plugins')?.all.map((t) => t.id)).toContain('qr-code');
      expect(solidGroups.find((g) => g.id === 'solid-inspect')?.all.map((t) => t.id)).toContain('printOrientation');
      expect(solidGroups.find((g) => g.id === 'solid-construct')?.all.map((t) => t.id)).not.toContain('printOrientation');

      // Default render: subtle top-right Plugins menu is present, solid-plugins group is hidden
      const defaultHtml = renderToStaticMarkup(<FusionRibbon />);
      expect(defaultHtml).toContain('aria-label="Plugins menu"');
      expect(defaultHtml).not.toContain('data-ribbon-group="solid-plugins"');

      // User enables solid-plugins and hides solid-primitives
      installMockWindow({
        [RIBBON_HIDDEN_GROUPS_KEY]: JSON.stringify(['solid-primitives']),
      });
      const customHtml = renderToStaticMarkup(<FusionRibbon />);
      expect(customHtml).toContain('data-ribbon-group="solid-plugins"');
      expect(customHtml).not.toContain('data-ribbon-group="solid-primitives"');

      // Round-trips hiddenGroups through workspace profile export/import
      const exported = useToolbarStore.getState().exportWorkspaceProfile();
      expect(exported.fusionRibbonLayout?.hiddenGroups).toEqual(['solid-primitives']);
      installMockWindow();
      expect(useToolbarStore.getState().importWorkspaceProfile(exported).ok).toBe(true);
      expect(loadHiddenGroups()).toEqual(['solid-primitives']);
    } finally {
      unregisterSketchTool('printOrientation');
      unregisterSketchTool('offsetPlane');
    }
  });
});
