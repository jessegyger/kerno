import { describe, expect, it } from 'vitest';
import {
  clampDockCoordinates,
  computeDockPlacement,
  defaultPanelDockSpec,
  defaultToolDockSpec,
  defaultToolDockSpecForTool,
  getDockBucket,
  inferHudLayoutFromCenter,
  maximizedPanelRect,
  sanitizeToolHudLayout,
  specFromRect,
  useToolDockStore,
} from './toolDockStore';
import { useToolbarStore } from './toolbarStore';

describe('toolDockStore layout and placement', () => {
  it('defaults desktop/tablet landscape to upper-right below the ViewCube as vertical', () => {
    const spec = defaultToolDockSpec(1440, 900, 'desktop');
    expect(spec.anchorX).toBe('right');
    expect(spec.anchorY).toBe('top');
    expect(spec.offsetY).toBeGreaterThanOrEqual(132);

    const placement = computeDockPlacement(spec, { width: 200, height: 220 }, 1440, 900);
    expect(placement.layout).toBe('vertical');
    expect(placement.pinX).toBe('right');
    expect(placement.pinY).toBe('top');
    expect(placement.right).toBe(12);
    expect(placement.left).toBe(1440 - 200 - 12);
    expect(placement.top).toBe(spec.offsetY);
  });

  it('defaults tablet portrait to upper-right vertical and phone screens to bottom-center horizontal ribbon', () => {
    const tabletPortrait = defaultToolDockSpec(768, 1024, 'tablet');
    expect(tabletPortrait.anchorX).toBe('right');
    expect(tabletPortrait.anchorY).toBe('top');
    const tabletPlaced = computeDockPlacement(tabletPortrait, { width: 268, height: 220 }, 768, 1024);
    expect(tabletPlaced.layout).toBe('vertical');
    expect(tabletPlaced.pinX).toBe('right');
    expect(tabletPlaced.pinY).toBe('top');

    // Expanding panel width while right-anchored keeps right offset locked so expansion goes inward.
    const narrow = computeDockPlacement(defaultToolDockSpec(1440, 900, 'desktop'), { width: 172, height: 140 }, 1440, 900);
    const expanded = computeDockPlacement(defaultToolDockSpec(1440, 900, 'desktop'), { width: 245, height: 260 }, 1440, 900);
    expect(narrow.right).toBe(12);
    expect(expanded.right).toBe(12);
    expect(expanded.left).toBeLessThan(narrow.left);

    const phonePortrait = defaultToolDockSpec(390, 844, 'phone');
    expect(phonePortrait.anchorX).toBe('center');
    expect(phonePortrait.anchorY).toBe('bottom');
    const phonePortraitPlaced = computeDockPlacement(phonePortrait, { width: 320, height: 64 }, 390, 844);
    expect(phonePortraitPlaced.layout).toBe('horizontal');

    const phoneLandscape = defaultToolDockSpec(568, 320, 'phone');
    expect(phoneLandscape.anchorX).toBe('center');
    const phonePlaced = computeDockPlacement(phoneLandscape, { width: 420, height: 56 }, 568, 320);
    expect(phonePlaced.layout).toBe('horizontal');
  });

  it('separates persisted buckets by device kind and orientation', () => {
    expect(getDockBucket(1280, 800, 'desktop')).toBe('desktop:landscape');
    expect(getDockBucket(800, 1280, 'tablet')).toBe('tablet:portrait');
    expect(getDockBucket(1024, 768, 'tablet')).toBe('tablet:landscape');
    expect(getDockBucket(390, 844, 'phone')).toBe('phone:portrait');
  });

  it('morphs to horizontal in middle-top and middle-bottom zones, vertical on sides', () => {
    expect(inferHudLayoutFromCenter(640, 90, 1280, 800)).toBe('horizontal');
    expect(inferHudLayoutFromCenter(640, 700, 1280, 800)).toBe('horizontal');
    expect(inferHudLayoutFromCenter(150, 90, 1280, 800)).toBe('vertical');
    expect(inferHudLayoutFromCenter(1120, 160, 1280, 800)).toBe('vertical');
    expect(inferHudLayoutFromCenter(160, 420, 1280, 800)).toBe('vertical');
    expect(inferHudLayoutFromCenter(1120, 420, 1280, 800)).toBe('vertical');
  });

  it('converts dragged positions to edge-relative specs and clamps cleanly inside viewport', () => {
    const topCenterSpec = specFromRect(440, 68, { width: 400, height: 48 }, 1280, 800);
    expect(topCenterSpec.anchorX).toBe('center');
    expect(topCenterSpec.anchorY).toBe('top');
    expect(topCenterSpec.layoutHint).toBe('horizontal');

    const leftSideSpec = specFromRect(16, 210, { width: 276, height: 220 }, 1280, 800);
    expect(leftSideSpec.anchorX).toBe('left');
    expect(leftSideSpec.offsetX).toBe(16);
    expect(leftSideSpec.layoutHint).toBe('vertical');

    const clamped = clampDockCoordinates(2000, -50, 276, 200, 1280, 800);
    expect(clamped.left).toBe(1280 - 276 - 8);
    expect(clamped.top).toBe(8);
  });

  it('places perf-log separately from default tool HUDs and persists per-tool positions & sizes through workspace export/import', () => {
    const perfDefault = defaultToolDockSpecForTool('perf-log', 1440, 900, 'desktop');
    const toolDefault = defaultToolDockSpec(1440, 900, 'desktop');
    expect(perfDefault).not.toBeNull();
    expect(perfDefault!.anchorY).toBe('bottom');
    expect(toolDefault.anchorY).toBe('top');

    const dock = useToolDockStore.getState();
    dock.resetAllToolLayouts();
    dock.setToolDock('extrude', 'desktop:landscape', {
      anchorX: 'left',
      offsetX: 24,
      anchorY: 'top',
      offsetY: 180,
      layoutHint: 'vertical',
    });
    dock.setToolSize('extrude', { width: 260, height: 310 });
    dock.setToolSize('perf-log', { width: 380, height: 420 });

    const exported = useToolbarStore.getState().exportWorkspaceProfile();
    expect(exported.toolHudLayout?.toolSizes['extrude']).toEqual({ width: 260, height: 310 });
    expect(exported.toolHudLayout?.toolSizes['perf-log']).toEqual({ width: 380, height: 420 });
    expect(exported.toolHudLayout?.toolDocks['extrude']?.['desktop:landscape']?.offsetX).toBe(24);

    // Wipe and restore via importWorkspaceProfile
    useToolDockStore.getState().resetAllToolLayouts();
    expect(useToolDockStore.getState().toolSizes['extrude']).toBeUndefined();

    const imported = useToolbarStore.getState().importWorkspaceProfile(exported);
    expect(imported.ok).toBe(true);
    expect(useToolDockStore.getState().toolSizes['extrude']).toEqual({ width: 260, height: 310 });
    expect(useToolDockStore.getState().toolSizes['perf-log']).toEqual({ width: 380, height: 420 });
    expect(useToolDockStore.getState().toolDocks['extrude']?.['desktop:landscape']?.offsetX).toBe(24);

    // Legacy flat DockMap still sanitizes cleanly
    const legacy = sanitizeToolHudLayout({
      'desktop:landscape': { anchorX: 'left', offsetX: 20, anchorY: 'top', offsetY: 120 },
    });
    expect(legacy?.docks['desktop:landscape']?.offsetX).toBe(20);
  });

  it('opens panels away from the shared tool dock and keeps their own defaults', () => {
    const tool = defaultToolDockSpec(1440, 900, 'desktop');
    const walker = defaultPanelDockSpec('sketch-walker', 1440, 900, 'desktop');
    expect(tool.anchorX).toBe('right');
    expect(walker.anchorX).toBe('center');
    expect(walker.anchorY).toBe('top');
    expect(walker.layoutHint).toBe('vertical');
    expect(walker.offsetY).toBeGreaterThan(44);

    const placed = computeDockPlacement(walker, { width: 560, height: 300 }, 1440, 900);
    expect(placed.pinX).toBe('center');
    expect(placed.layout).toBe('vertical');

    expect(defaultPanelDockSpec('perf-log', 1440, 900, 'desktop').anchorY).toBe('bottom');
    expect(defaultPanelDockSpec('appearance', 1440, 900, 'desktop').anchorX).toBe('right');

    // A phone still opens a panel under the toolbar, never off-screen.
    const phone = defaultPanelDockSpec('variables', 390, 844, 'phone');
    expect(phone.anchorX).toBe('center');
    expect(phone.offsetY).toBeGreaterThan(38);
  });

  it('maximizes a panel inside the chrome, clear of the timeline', () => {
    const rect = maximizedPanelRect(1440, 900);
    expect(rect.left).toBe(8);
    expect(rect.top).toBeGreaterThan(8);
    expect(rect.left + rect.width).toBe(1440 - 8);
    expect(rect.top + rect.height).toBe(900 - 32 - 8);

    const phone = maximizedPanelRect(390, 844);
    expect(phone.width).toBe(390 - 16);
    expect(phone.left + phone.width).toBe(390 - 8);
    expect(phone.height).toBeGreaterThan(300);
  });
});
