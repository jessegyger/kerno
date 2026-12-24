import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TOOLBAR_BUTTON_SIZE,
  MAX_TOOLBAR_BUTTON_SIZE,
  MIN_TOOLBAR_BUTTON_SIZE,
  defaultWorkspaceProfile,
  snapToolbarDrag,
  useToolbarStore,
} from './toolbarStore';

describe('toolbarStore', () => {
  beforeEach(() => {
    useToolbarStore.getState().resetToolbars();
    useToolbarStore.setState({ customizing: false, cloudProfile: null, cloudSavedProfile: null, keybindings: {} });
  });

  it('starts with the default main toolbar and supports pinning, popping out, and tearing off menus', () => {
    const store = useToolbarStore.getState();
    expect(store.toolbars).toHaveLength(1);
    expect(store.toolbars[0].id).toBe('main');
    expect(store.toolbars[0].dock).toBe('top');
    expect(store.toolbars[0].centered).toBe(true);

    store.pinToolToMain('extrude');
    store.pinToolToMain('extrude'); // no duplicate pin
    const mainItems = useToolbarStore.getState().toolbars[0].items;
    expect(mainItems.filter((i) => i.kind === 'tool' && i.toolId === 'extrude')).toHaveLength(1);

    const poppedId = useToolbarStore.getState().popOutTool('fillet', { x: 240, y: 180 });
    expect(useToolbarStore.getState().toolbars).toHaveLength(2);
    const popped = useToolbarStore.getState().toolbars.find((b) => b.id === poppedId);
    expect(popped?.items).toEqual([{ kind: 'tool', toolId: 'fillet' }]);
    expect(popped?.dock).toBe('float');

    const tornId = useToolbarStore.getState().tearOffMenu('solid', ['extrude', 'fillet', 'shell']);
    expect(tornId).toBeTruthy();
    const torn = useToolbarStore.getState().toolbars.find((b) => b.id === tornId);
    expect(torn?.items).toEqual([
      { kind: 'tool', toolId: 'extrude' },
      { kind: 'tool', toolId: 'fillet' },
      { kind: 'tool', toolId: 'shell' },
    ]);
  });

  it('supports adding, moving, and removing dividers and deletes empty secondary toolbars', () => {
    const store = useToolbarStore.getState();
    const barId = store.popOutTool('line', { x: 100, y: 120 });
    store.addDivider(barId, 1);
    store.insertItem(barId, { kind: 'tool', toolId: 'circle' }, 2);

    const bar = useToolbarStore.getState().toolbars.find((b) => b.id === barId)!;
    expect(bar.items.map((i) => i.kind)).toEqual(['tool', 'divider', 'tool']);

    // Move circle from secondary bar to main bar
    useToolbarStore.getState().moveItem(barId, 2, 'main', 0);
    expect(useToolbarStore.getState().toolbars[0].items[0]).toEqual({ kind: 'tool', toolId: 'circle' });

    // Remove remaining items from secondary bar -> bar auto-deletes
    useToolbarStore.getState().removeItem(barId, 1);
    useToolbarStore.getState().removeItem(barId, 0);
    expect(useToolbarStore.getState().toolbars.some((b) => b.id === barId)).toBe(false);
  });

  it('docks to viewport edges with pointer hysteresis, keeps orientation when floating, and snaps magnetically', () => {
    const chrome = { toolbarTop: 46 };
    // Pointer near left wall -> docks left and flips vertical once
    const leftSnap = snapToolbarDrag(
      'bar_1',
      12,
      240,
      { width: 200, height: 46 },
      [],
      1280,
      800,
      chrome,
      'horizontal',
      { pointer: { x: 20, y: 260 }, previousDock: 'float', flippedSize: { width: 46, height: 200 } },
    );
    expect(leftSnap.dock).toBe('left');
    expect(leftSnap.orientation).toBe('vertical');

    // Pull back into the middle of the screen -> floats freely and STAYS vertical (no oscillation!)
    const floated = snapToolbarDrag(
      'bar_1',
      500,
      300,
      { width: 46, height: 200 },
      [],
      1280,
      800,
      chrome,
      leftSnap.orientation,
      { pointer: { x: 520, y: 314 }, previousDock: leftSnap.dock, flippedSize: { width: 200, height: 46 } },
    );
    expect(floated.dock).toBe('float');
    expect(floated.orientation).toBe('vertical');
    expect(floated.left).toBe(500);
    expect(floated.top).toBe(300);

    // Drag near top-center -> docks top, flips horizontal, and centers
    const topCenter = snapToolbarDrag(
      'bar_1',
      535,
      50,
      { width: 200, height: 46 },
      [],
      1280,
      800,
      chrome,
      'horizontal',
      { pointer: { x: 640, y: 55 }, previousDock: 'float', flippedSize: { width: 46, height: 200 } },
    );
    expect(topCenter.dock).toBe('top');
    expect(topCenter.centered).toBe(true);
    expect(topCenter.orientation).toBe('horizontal');

    // Magnetic snap flush to right edge of another floating toolbar
    const other = { id: 'bar_other', left: 300, top: 200, width: 160, height: 46 };
    const magnet = snapToolbarDrag(
      'bar_1',
      472, // within MAGNET_SNAP_PX of 300 + 160 + 6 = 466
      204, // within MAGNET_SNAP_PX of 200
      { width: 120, height: 46 },
      [other],
      1280,
      800,
      chrome,
      'horizontal',
      { pointer: { x: 500, y: 220 }, previousDock: 'float' },
    );
    expect(magnet.left).toBe(466);
    expect(magnet.top).toBe(200);
    expect(magnet.snapGuide?.axis).toBe('x');
  });

  it('switches workflowPreset between minimal and fusion and preserves it in exported JSON', () => {
    expect(useToolbarStore.getState().workflowPreset).toBe('minimal');
    useToolbarStore.getState().setWorkflowPreset('fusion');
    expect(useToolbarStore.getState().workflowPreset).toBe('fusion');

    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    expect(exported.workflowPreset).toBe('fusion');

    useToolbarStore.getState().setWorkflowPreset('minimal');
    expect(useToolbarStore.getState().workflowPreset).toBe('minimal');

    const res = useToolbarStore.getState().importWorkspaceProfile(exported);
    expect(res).toEqual({ ok: true });
    expect(useToolbarStore.getState().workflowPreset).toBe('fusion');
  });

  it('clamps button size and round-trips exported JSON profiles including future keybindings', () => {
    useToolbarStore.getState().setButtonSize(999);
    expect(useToolbarStore.getState().buttonSize).toBe(MAX_TOOLBAR_BUTTON_SIZE);
    useToolbarStore.getState().setButtonSize(5);
    expect(useToolbarStore.getState().buttonSize).toBe(MIN_TOOLBAR_BUTTON_SIZE);

    useToolbarStore.getState().setButtonSize(44);
    useToolbarStore.getState().pinToolToMain('extrude');
    useToolbarStore.setState({ keybindings: { 'solid.extrude': 'E' } });

    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    expect(exported.version).toBe(1);
    expect(exported.buttonSize).toBe(44);
    expect(exported.keybindings).toEqual({ 'solid.extrude': 'E' });

    useToolbarStore.getState().resetToolbars();
    useToolbarStore.setState({ keybindings: {} });
    expect(useToolbarStore.getState().buttonSize).toBe(DEFAULT_TOOLBAR_BUTTON_SIZE);

    const imported = useToolbarStore.getState().importWorkspaceProfile(exported);
    expect(imported).toEqual({ ok: true });
    expect(useToolbarStore.getState().buttonSize).toBe(44);
    expect(useToolbarStore.getState().keybindings).toEqual({ 'solid.extrude': 'E' });

    const bad = useToolbarStore.getState().importWorkspaceProfile({ version: 99, toolbars: [] });
    expect(bad.ok).toBe(false);
  });

  it('stores synced cloud profile without auto-applying until applyCloudProfile is called', () => {
    const cloudProfile = {
      ...defaultWorkspaceProfile(),
      buttonSize: 48,
      toolbars: [
        ...defaultWorkspaceProfile().toolbars,
        {
          id: 'cloud_bar',
          items: [{ kind: 'tool' as const, toolId: 'fillet' }],
          dock: 'left' as const,
          x: 8,
          y: 120,
          centered: false,
          orientation: 'vertical' as const,
        },
      ],
    };

    // Receiving cloud profile does NOT overwrite active local layout
    useToolbarStore.getState().setCloudProfile(cloudProfile);
    expect(useToolbarStore.getState().buttonSize).toBe(DEFAULT_TOOLBAR_BUTTON_SIZE);
    expect(useToolbarStore.getState().toolbars).toHaveLength(1);
    expect(useToolbarStore.getState().cloudProfile?.buttonSize).toBe(48);

    // Explicit user Apply loads it
    const applied = useToolbarStore.getState().applyCloudProfile();
    expect(applied).toBe(true);
    expect(useToolbarStore.getState().buttonSize).toBe(48);
    expect(useToolbarStore.getState().toolbars).toHaveLength(2);
  });

  it('supports custom keybinding overrides, unbinding, chords, and Fusion 360 preset', async () => {
    const {
      FUSION_360_KEYBINDINGS,
      effectiveToolShortcut,
      findToolForShortcutEvent,
      normalizeShortcut,
    } = await import('./keybindings');

    expect(normalizeShortcut('shift+f')).toBe('Shift+F');
    expect(normalizeShortcut('cmd+alt+k')).toBe('Ctrl+Alt+K');

    const tools = [
      { id: 'extrude', label: 'Extrude', section: 'Solid', shortcut: 'E', icon: null, start: () => {} },
      { id: 'fillet', label: 'Fillet', section: 'Solid', shortcut: 'F', icon: null, start: () => {} },
      { id: 'hole', label: 'Hole', section: 'Solid', icon: null, start: () => {} },
    ];

    useToolbarStore.getState().setKeybinding('extrude', 'Shift+E');
    useToolbarStore.getState().setKeybinding('fillet', ''); // unbind
    useToolbarStore.getState().setKeybinding('hole', 'H');

    const kb = useToolbarStore.getState().keybindings;
    expect(effectiveToolShortcut(tools[0], kb)).toBe('Shift+E');
    expect(effectiveToolShortcut(tools[1], kb)).toBe('');
    expect(effectiveToolShortcut(tools[2], kb)).toBe('H');

    // Old 'E' no longer triggers extrude; 'Shift+E' does
    expect(
      findToolForShortcutEvent({ key: 'e', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, tools, kb),
    ).toBeUndefined();
    expect(
      findToolForShortcutEvent({ key: 'E', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }, tools, kb)?.id,
    ).toBe('extrude');
    // Unbound 'F' does not trigger fillet
    expect(
      findToolForShortcutEvent({ key: 'f', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, tools, kb),
    ).toBeUndefined();
    // Newly bound 'H' triggers hole
    expect(
      findToolForShortcutEvent({ key: 'h', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, tools, kb)?.id,
    ).toBe('hole');

    useToolbarStore.getState().applyKeybindingsPreset(FUSION_360_KEYBINDINGS);
    expect(useToolbarStore.getState().keybindings.hole).toBe('H');
    useToolbarStore.getState().resetAllKeybindings();
    expect(useToolbarStore.getState().keybindings).toEqual({});
  });

  it('supports per-toolbar buttonSize override, clamping, export/import, and Auto reset', () => {
    const store = useToolbarStore.getState();
    const customId = store.popOutTool('line', { x: 100, y: 120 });

    store.setToolbarButtonSize(customId, 46);
    expect(useToolbarStore.getState().toolbars.find((b) => b.id === customId)?.buttonSize).toBe(46);
    expect(useToolbarStore.getState().toolbars.find((b) => b.id === 'main')?.buttonSize).toBeUndefined();

    // Clamps to allowed range
    useToolbarStore.getState().setToolbarButtonSize(customId, 999);
    expect(useToolbarStore.getState().toolbars.find((b) => b.id === customId)?.buttonSize).toBe(
      MAX_TOOLBAR_BUTTON_SIZE,
    );
    useToolbarStore.getState().setToolbarButtonSize(customId, 5);
    expect(useToolbarStore.getState().toolbars.find((b) => b.id === customId)?.buttonSize).toBe(
      MIN_TOOLBAR_BUTTON_SIZE,
    );

    // Round-trips through workspace export/import
    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    useToolbarStore.getState().resetToolbars();
    const res = useToolbarStore.getState().importWorkspaceProfile(exported);
    expect(res).toEqual({ ok: true });
    expect(useToolbarStore.getState().toolbars.find((b) => b.id === customId)?.buttonSize).toBe(
      MIN_TOOLBAR_BUTTON_SIZE,
    );

    // Passing null clears override back to Auto (follows global buttonSize)
    useToolbarStore.getState().setToolbarButtonSize(customId, null);
    expect(useToolbarStore.getState().toolbars.find((b) => b.id === customId)?.buttonSize).toBeUndefined();
  });
});
