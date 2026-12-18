import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesignStore } from '../session/designStore';
import { useAssetStore } from '../session/assetStore';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { usePrintStore } from '../print/printStore';
import { useSettingsStore } from './settingsStore';
import { useSketchStore } from '../sketch/store';
import {
  handleBrowserBack,
  shouldAutoCloseDesignDrawer,
  shouldConfirmPageLeave,
} from './browserBackGuard';

function resetStores() {
  useSettingsStore.setState({ open: false });
  useAssetStore.setState({ open: false });
  useFusionLibraryStore.setState({ open: false });
  usePrintStore.setState({ active: false });
  useDesignStore.setState({
    drawerOpen: false,
    activeFolderId: null,
    index: {
      version: 1,
      activeId: null,
      openTabIds: [],
      designs: [],
      folders: [
        { id: 'f_root', name: 'Brackets', parentId: null, created: '2026-01-01T00:00:00Z' },
        { id: 'f_child', name: 'V2', parentId: 'f_root', created: '2026-01-02T00:00:00Z' },
      ],
    },
  });
}

describe('browserBackGuard', () => {
  beforeEach(resetStores);

  it('steps up folder by folder in the Designs drawer on Back', () => {
    useDesignStore.setState({ drawerOpen: true, activeFolderId: 'f_child' });
    const ctx = {
      isCommandPaletteOpen: () => false,
      closeCommandPalette: vi.fn(),
      isCompactViewport: () => false,
    };

    expect(handleBrowserBack(ctx)).toBe('designFolderUp');
    expect(useDesignStore.getState().activeFolderId).toBe('f_root');
    expect(useDesignStore.getState().drawerOpen).toBe(true);

    expect(handleBrowserBack(ctx)).toBe('designFolderUp');
    expect(useDesignStore.getState().activeFolderId).toBeNull();
    expect(useDesignStore.getState().drawerOpen).toBe(true);

    // At root on wide desktop screen, stays safely in Kerno without closing the open drawer
    expect(handleBrowserBack(ctx)).toBe('absorbed');
    expect(useDesignStore.getState().drawerOpen).toBe(true);
  });

  it('closes the Designs drawer at root on compact/mobile/tablet screens', () => {
    useDesignStore.setState({ drawerOpen: true, activeFolderId: null });
    const outcome = handleBrowserBack({
      isCommandPaletteOpen: () => false,
      closeCommandPalette: vi.fn(),
      isCompactViewport: () => true,
    });
    expect(outcome).toBe('designDrawerClose');
    expect(useDesignStore.getState().drawerOpen).toBe(false);
  });

  it('closes full-screen overlays before touching the Designs drawer', () => {
    let paletteOpen = true;
    useSettingsStore.setState({ open: true });
    useAssetStore.setState({ open: true });
    useFusionLibraryStore.setState({ open: true });
    usePrintStore.setState({ active: true });
    useDesignStore.setState({ drawerOpen: true, activeFolderId: 'f_root' });

    const ctx = {
      isCommandPaletteOpen: () => paletteOpen,
      closeCommandPalette: () => {
        paletteOpen = false;
      },
      isCompactViewport: () => false,
    };

    expect(handleBrowserBack(ctx)).toBe('commandPalette');
    expect(paletteOpen).toBe(false);

    expect(handleBrowserBack(ctx)).toBe('settings');
    expect(useSettingsStore.getState().open).toBe(false);

    expect(handleBrowserBack(ctx)).toBe('assets');
    expect(useAssetStore.getState().open).toBe(false);

    expect(handleBrowserBack(ctx)).toBe('fusionLibrary');
    expect(useFusionLibraryStore.getState().open).toBe(false);

    expect(handleBrowserBack(ctx)).toBe('print');
    expect(usePrintStore.getState().active).toBe(false);

    expect(handleBrowserBack(ctx)).toBe('designFolderUp');
    expect(useDesignStore.getState().activeFolderId).toBeNull();
  });

  it('absorbs accidental Back in the main CAD viewport', () => {
    const outcome = handleBrowserBack({
      isCommandPaletteOpen: () => false,
      closeCommandPalette: vi.fn(),
      isCompactViewport: () => false,
    });
    expect(outcome).toBe('absorbed');
  });

  it('keeps the Designs drawer open on wide desktop and auto-closes on mobile, tablet, and narrow/portrait screens', () => {
    expect(shouldAutoCloseDesignDrawer('desktop', 1440, 900)).toBe(false);
    expect(shouldAutoCloseDesignDrawer('desktop', 1024, 768)).toBe(false);
    expect(shouldAutoCloseDesignDrawer('desktop', 800, 900)).toBe(true);
    expect(shouldAutoCloseDesignDrawer('desktop', 1000, 1280)).toBe(true);
    expect(shouldAutoCloseDesignDrawer('tablet', 1024, 768)).toBe(true);
    expect(shouldAutoCloseDesignDrawer('phone', 412, 915)).toBe(true);
  });

  it('respects the Ask before closing or leaving setting (on by default, switchable off)', () => {
    useSettingsStore.setState({ confirmBeforeClose: true });
    useDesignStore.setState({ status: 'clean' });
    useSketchStore.setState({ mode: 'idle' });
    expect(shouldConfirmPageLeave()).toBe(true);

    useSettingsStore.setState({ confirmBeforeClose: false });
    useDesignStore.setState({ status: 'pending' });
    useSketchStore.setState({ mode: 'draw' });
    expect(shouldConfirmPageLeave()).toBe(false);

    useSettingsStore.setState({ confirmBeforeClose: true });
    useDesignStore.setState({ status: 'clean' });
    useSketchStore.setState({ mode: 'idle' });
  });
});
