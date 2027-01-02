import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ArrowBigUp,
  Calculator,
  Check,
  CornerDownLeft,
  Eye,
  GripHorizontal,
  GripVertical,
  Pin,
  Plus,
  Puzzle,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  SquareArrowOutUpRight,
  Trash2,
  X,
} from 'lucide-react';
import { TOUCH_KEY_SPECS, triggerTouchKeyAction, useTouchKeysStore } from './touchKeysStore';
import { useTouchShiftStore } from './touchShiftStore';
import { ToolbarAddPicker } from './ToolbarAddPicker';
import { buildExtraToolbarTools, toolColorFor, useCanUndoRedo } from './toolbarCatalog';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from './windowFocus';
import { tSection, tTool, useT } from '../i18n';
import '../sketch/lineTool';
import '../sketch/rectTool';
import '../sketch/circleTool';
import '../sketch/arcTool';
import '../sketch/splineTool';
import '../sketch/polygonTool';
import '../sketch/pointTool';
import '../sketch/trimTool';
import '../sketch/extendTool';
import '../sketch/mirrorTool';
import '../sketch/offsetTool';
import '../sketch/fillet2dTool';
import '../sketch/chamferTool';
import '../sketch/sketchMoveTool';
import '../sketch/patternRectTool';
import '../sketch/patternCircTool';
import '../sketch/patternPathTool';
import '../sketch/constraintTools';
import '../solid/extrudeTool';
import '../solid/filletTool';
import '../solid/chamferTool';
import '../plugins/registry';
import '../solid/holeTool';
import '../solid/threadTool';
import '../solid/moveTool';
import '../solid/headlessFeatureTools';
import '../construction/constructionPlaneTools';
import '../solid/sectionAnalysisTool';
import '../physics/physicsTool';
import '../measure/measureTool';
import { sketchSections, type SketchToolDef } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useVariablesWindow } from './variablesStore';
import { usePluginsWindow } from './pluginsWindowStore';
import { usePluginStore } from '../plugins/registry';
import { ConstraintsMark, FxMark, PrimitivesMark, SketchMark, SolidMark, ToolsMark } from './marks';
import { MenuItem, menuDividerStyle, menuItemStyle, menuPanelStyle } from './Menu';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { ToolHudShell } from './ToolHudShell';
import {
  publishToolbarBottom,
  publishTopRightToolbarBottom,
  useChromeInsets,
  useDesignBarBounds,
} from './chromeLayout';
import { FusionRibbon } from './FusionRibbon';
import {
  MAX_TOOLBAR_BUTTON_SIZE,
  MIN_TOOLBAR_BUTTON_SIZE,
  resolveToolbarPosition,
  snapToolbarDrag,
  useToolbarStore,
  type SnapGuide,
  type ToolbarInstance,
  type ToolbarItem,
  type ToolbarMenuId,
  type ToolbarOrientation,
  type ToolbarRect,
} from './toolbarStore';

interface OpenMenuState {
  toolbarId: string;
  menuId: ToolbarMenuId;
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  dock: ToolbarInstance['dock'];
}

interface ContextMenuState {
  x: number;
  y: number;
  toolbarSizeId?: string;
  items: { label: string; icon?: ReactNode; danger?: boolean; onClick: () => void }[];
}

interface BarDragState {
  barId: string;
  left: number;
  top: number;
  orientation: ToolbarOrientation;
  snapGuide: SnapGuide | null;
}

type ItemDragSource =
  | { kind: 'catalog-tool'; toolId: string; label: string; icon: ReactNode; color: string }
  | { kind: 'catalog-divider'; label: string }
  | {
      kind: 'toolbar-item';
      toolbarId: string;
      index: number;
      item: ToolbarItem;
      label: string;
      icon: ReactNode;
      color?: string;
    };

interface ItemDragState {
  source: ItemDragSource;
  x: number;
  y: number;
  dropTarget: { toolbarId: string; index: number } | null;
  dropReady: boolean;
}

export type MenuDragIntent = 'pending' | 'scroll' | 'tear-off';

/**
 * Disambiguate vertical scrolling from sideways tear-off inside a toolbar dropdown menu.
 * Vertical (or mostly-vertical) movement locks to scrolling so you never tear off while
 * scrolling an overflowing list; sideways drags tear the tool off cleanly.
 */
export function classifyMenuDragIntent(
  dx: number,
  dy: number,
  customizing = false,
): MenuDragIntent {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  const verticalThreshold = 8;
  const horizontalThreshold = customizing ? 10 : 12;
  if (absX < horizontalThreshold && absY < verticalThreshold) return 'pending';
  if (absY >= verticalThreshold && absY >= absX) return 'scroll';
  if (absX >= horizontalThreshold && absX > absY * 1.2) return 'tear-off';
  if (Math.hypot(dx, dy) >= horizontalThreshold + 6) {
    return absX > absY ? 'tear-off' : 'scroll';
  }
  return 'pending';
}

/**
 * Customizable CAD toolbar workspace.
 * Supports multiple moveable, edge-dockable, magnetically-snappable toolbars,
 * pinned icon-only tool buttons, tear-off dropdowns, custom dividers, and Customize Mode.
 */
export function SketchToolbar() {
  const toolbars = useToolbarStore((s) => s.toolbars);
  const storedButtonSize = useToolbarStore((s) => s.buttonSize);
  const setButtonSize = useToolbarStore((s) => s.setButtonSize);
  const setToolbarButtonSize = useToolbarStore((s) => s.setToolbarButtonSize);
  const workflowPreset = useToolbarStore((s) => s.workflowPreset);
  const customizing = useToolbarStore((s) => s.customizing);
  const setCustomizing = useToolbarStore((s) => s.setCustomizing);
  const moveToolbar = useToolbarStore((s) => s.moveToolbar);
  const rotateToolbar = useToolbarStore((s) => s.rotateToolbar);
  const pinToolToMain = useToolbarStore((s) => s.pinToolToMain);
  const popOutTool = useToolbarStore((s) => s.popOutTool);
  const tearOffMenu = useToolbarStore((s) => s.tearOffMenu);
  const addDivider = useToolbarStore((s) => s.addDivider);
  const insertItem = useToolbarStore((s) => s.insertItem);
  const moveItem = useToolbarStore((s) => s.moveItem);
  const tearOffItem = useToolbarStore((s) => s.tearOffItem);
  const removeItem = useToolbarStore((s) => s.removeItem);
  const removeToolbar = useToolbarStore((s) => s.removeToolbar);
  const resetToolbars = useToolbarStore((s) => s.resetToolbars);

  const [openMenu, setOpenMenu] = useState<OpenMenuState | null>(null);
  const [hoveredPluginBadgeId, setHoveredPluginBadgeId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [hoveredCustomizeKey, setHoveredCustomizeKey] = useState<string | null>(null);
  const [sizeOpen, setSizeOpen] = useState(false);
  const [barDrag, setBarDrag] = useState<BarDragState | null>(null);
  const [itemDrag, setItemDrag] = useState<ItemDragState | null>(null);

  // The toolbar is a focus surface too: clicking it lifts it (and its open menu) above
  // any floating window, instead of the window always winning by a fixed z-index.
  const surfaceId = 'toolbar:compact';
  const t = useT();
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const raiseToolbar = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    if (workflowPreset === 'fusion') return;
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId, workflowPreset]);
  const [viewportSize, setViewportSize] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [measuredSizes, setMeasuredSizes] = useState<Record<string, { width: number; height: number }>>({});

  const barElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const suppressContextUntilRef = useRef<number>(0);
  const isBarDraggingRef = useRef<boolean>(false);
  const isItemDraggingRef = useRef<boolean>(false);

  const openSettings = useSettingsStore((s) => s.openSettings);
  const chrome = useChromeInsets();
  const buttonSize = storedButtonSize;
  const designBarBounds = useDesignBarBounds();
  const settingsOpen = useSettingsStore((s) => s.open);
  const settingsSection = useSettingsStore((s) => s.section);
  const variablesOpen = useVariablesWindow((s) => s.open);
  const pluginsOpen = usePluginsWindow((s) => s.open);
  const pluginRecords = usePluginStore((s) => s.records);
  const mode = useSketchStore((s) => s.mode);
  const drawTool = useSketchStore((s) => s.tool);
  const constraintTool = useSketchStore((s) => s.constraintTool);
  const finishSketch = useSketchStore((s) => s.finishSketch);
  const inSketch = mode === 'sketch' || mode === 'draw';
  const drawing = mode === 'draw' || mode === 'pick-plane' || mode === 'pick-sketch';
  const activeToolId = useToolCoordinator((s) => s.activeToolId);
  const activeSection = useToolCoordinator((s) => s.activeSection);
  const externalToolbarDrop = useTouchKeysStore((s) => s.externalToolbarDrop);
  const numpadOpen = useTouchKeysStore((s) => s.numpadOpen);
  const touchShiftHeld = useTouchShiftStore((s) => s.held);
  const touchShiftLocked = useTouchShiftStore((s) => s.locked);
  const { canUndo, canRedo } = useCanUndoRedo();
  const [addPicker, setAddPicker] = useState<{
    toolbarId: string;
    anchor: { left: number; top: number; right: number; bottom: number };
  } | null>(null);

  // Track window viewport dimensions
  useEffect(() => {
    const onResize = () => setViewportSize({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Measure toolbar dimensions so clamping, centering, and snapping use live sizes
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const measureAll = () => {
      setMeasuredSizes((prev) => {
        let changed = false;
        const next: Record<string, { width: number; height: number }> = { ...prev };
        for (const [id, el] of barElsRef.current.entries()) {
          const rect = el.getBoundingClientRect();
          const w = Math.round(rect.width);
          const h = Math.round(rect.height);
          if (w > 0 && h > 0 && (prev[id]?.width !== w || prev[id]?.height !== h)) {
            next[id] = { width: w, height: h };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    measureAll();
    const observer = new ResizeObserver(measureAll);
    for (const el of barElsRef.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [toolbars, buttonSize, inSketch, customizing]);

  // Publish phone toolbar bottom for mobile chrome layout, and top-right toolbar clearance
  // on tablet/desktop whenever tabs push a top toolbar into the ViewCube corner.
  useEffect(() => {
    if (workflowPreset === 'fusion') return;
    const publish = () => {
      if (chrome.phone) {
        publishTopRightToolbarBottom(null);
        const mainEl = barElsRef.current.get('main') ?? barElsRef.current.values().next().value;
        if (!mainEl) {
          publishToolbarBottom(null);
          return;
        }
        const rect = mainEl.getBoundingClientRect();
        publishToolbarBottom(rect.bottom + 8);
        return;
      }
      publishToolbarBottom(null);
      const vw = window.innerWidth;
      let maxRightBottom = 0;
      for (const el of barElsRef.current.values()) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.top < 110 && rect.right > vw - 144) {
          maxRightBottom = Math.max(maxRightBottom, Math.ceil(rect.bottom + 8));
        }
      }
      publishTopRightToolbarBottom(maxRightBottom > 0 ? maxRightBottom : null);
    };
    publish();
    const raf = window.requestAnimationFrame(publish);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(publish) : null;
    if (observer) {
      for (const el of barElsRef.current.values()) observer.observe(el);
    }
    window.addEventListener('resize', publish);
    return () => {
      window.cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('resize', publish);
      if (useToolbarStore.getState().workflowPreset !== 'fusion') {
        publishToolbarBottom(null);
        publishTopRightToolbarBottom(null);
      }
    };
  }, [workflowPreset, chrome.phone, chrome.toolbarTop, inSketch, openMenu, toolbars, buttonSize, designBarBounds, viewportSize, measuredSizes]);

  // Dismiss open dropdown / context menu on outside click or Escape
  useEffect(() => {
    if (!openMenu && !contextMenu && !customizing) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (contextMenu && !contextMenuRef.current?.contains(target)) {
        setContextMenu(null);
      }
      if (openMenu) {
        const insideMenu = menuPanelRef.current?.contains(target);
        const insideBar = Array.from(barElsRef.current.values()).some((el) => el.contains(target));
        if (!insideMenu && !insideBar) setOpenMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (contextMenu) {
        setContextMenu(null);
      } else if (openMenu) {
        setOpenMenu(null);
      } else if (customizing) {
        setCustomizing(false);
      }
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu, contextMenu, customizing, setCustomizing]);

  const { groups, toolsById } = useMemo(() => {
    const sections = sketchSections();
    const sketchGroup = {
      section: 'Draw',
      tools: sections
        .filter((s) => s.section === 'Draw' || s.section === 'Sketch')
        .flatMap((s) => s.tools),
    };
    const constraintsGroup = sections.find((s) => s.section === 'Constraints') ?? {
      section: 'Constraints',
      tools: [],
    };
    const solidGroup = sections.find((s) => s.section === 'Solid') ?? {
      section: 'Solid',
      tools: [],
    };
    const primitivesGroup = sections.find((s) => s.section === 'Primitives') ?? {
      section: 'Primitives',
      tools: [],
    };
    const rawConstructionGroup = sections.find((s) => s.section === 'Construction') ?? {
      section: 'Construction',
      tools: [],
    };
    const constructionGroup = {
      ...rawConstructionGroup,
      tools: [
        ...rawConstructionGroup.tools.filter(
          (t) =>
            t.id !== 'sectionAnalysis' &&
            t.id !== 'overhangAnalysis' &&
            t.id !== 'measure' &&
            t.id !== 'comparator' &&
            t.id !== 'physics',
        ),
        ...rawConstructionGroup.tools.filter((t) => t.id === 'measure'),
        ...rawConstructionGroup.tools.filter((t) => t.id === 'sectionAnalysis'),
        ...rawConstructionGroup.tools.filter((t) => t.id === 'overhangAnalysis'),
        ...rawConstructionGroup.tools.filter((t) => t.id === 'physics'),
        ...rawConstructionGroup.tools.filter((t) => t.id === 'comparator'),
      ],
    };

    const pluginsGroup = sections.find((s) => s.section === 'Plugins') ?? {
      section: 'Plugins',
      tools: [],
    };

    const byId = new Map<string, { tool: SketchToolDef; section: string; color: string }>();
    const registerGroup = (grp: { section: string; tools: SketchToolDef[] }) => {
      for (const tool of grp.tools) {
        byId.set(tool.id, { tool, section: grp.section, color: tool.customColor ?? toolColorFor(tool.id, grp.section) });
      }
    };
    registerGroup(sketchGroup);
    registerGroup(constraintsGroup);
    registerGroup(solidGroup);
    registerGroup(primitivesGroup);
    registerGroup(constructionGroup);
    registerGroup(pluginsGroup);

    // Extra draggable actions that live outside sketchSections() (Edit, Variables, File/Libraries).
    for (const extra of buildExtraToolbarTools()) {
      byId.set(extra.tool.id, extra);
    }

    return {
      groups: {
        sketch: sketchGroup,
        constraints: constraintsGroup,
        solid: solidGroup,
        primitives: primitivesGroup,
        construction: constructionGroup,
        plugins: pluginsGroup,
      },
      toolsById: byId,
    };
  }, [pluginRecords]);

  const iconScale = buttonSize / 38;
  const iconSize = Math.max(14, Math.round(18 * iconScale));

  const runTool = (tool: SketchToolDef) => {
    setOpenMenu(null);
    tool.start();
  };

  const isContextSuppressed = () =>
    isBarDraggingRef.current ||
    isItemDraggingRef.current ||
    performance.now() < suppressContextUntilRef.current;

  const buildToolbarMenuItems = (bar: ToolbarInstance): ContextMenuState['items'] => {
    const isVertical = bar.orientation === 'vertical';
    const menuItems: ContextMenuState['items'] = [
      {
        label: customizing ? t('chrB.tb.finishCustomizing') : t('chrB.tb.customizeEllipsis'),
        icon: <SlidersHorizontal size={14} />,
        onClick: () => setCustomizing(!customizing),
      },
      {
        label: t('chrB.tb.addDivider'),
        icon: <Plus size={14} />,
        onClick: () => addDivider(bar.id),
      },
    ];
    if (bar.dock === 'float') {
      menuItems.push({
        label: isVertical ? t('chrB.tb.flipHorizontal') : t('chrB.tb.flipVertical'),
        icon: <RotateCw size={14} />,
        onClick: () => rotateToolbar(bar.id),
      });
    }
    if (toolbars.length > 1) {
      menuItems.push({
        label: t('chrB.tb.removeToolbar'),
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: () => removeToolbar(bar.id),
      });
    }
    menuItems.push({
      label: t('chrB.tb.resetAllToolbars'),
      icon: <RotateCcw size={14} />,
      onClick: () => resetToolbars(),
    });
    return menuItems;
  };

  // Start dragging a toolbar by its grip handle or empty background (always available).
  // On the grip handle, a short tap without crossing the drag threshold opens the toolbar menu.
  const beginBarDrag = (
    bar: ToolbarInstance,
    event: ReactPointerEvent<HTMLDivElement>,
    options?: { openMenuOnTap?: boolean },
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const dragThreshold = event.pointerType === 'mouse' ? 6 : 8;
    let moved = false;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // Synthetic or unsupported pointer capture
    }
    suppressContextUntilRef.current = performance.now() + 800;
    setOpenMenu(null);
    setContextMenu(null);

    const el = barElsRef.current.get(bar.id);
    if (!el) {
      isBarDraggingRef.current = false;
      return;
    }
    const startRect = el.getBoundingClientRect();
    let offsetX = event.clientX - startRect.left;
    let offsetY = event.clientY - startRect.top;

    const otherRects: ToolbarRect[] = [];
    for (const [otherId, otherEl] of barElsRef.current.entries()) {
      if (otherId === bar.id) continue;
      const r = otherEl.getBoundingClientRect();
      otherRects.push({ id: otherId, left: r.left, top: r.top, width: r.width, height: r.height });
    }

    const initialSize = { width: startRect.width, height: startRect.height };
    const swappedSize = { width: startRect.height, height: startRect.width };

    let activeOrientation: ToolbarOrientation = bar.orientation;
    let activeDock = bar.dock;
    let lastSnapped = snapToolbarDrag(
      bar.id,
      startRect.left,
      startRect.top,
      initialSize,
      otherRects,
      window.innerWidth,
      window.innerHeight,
      chrome,
      activeOrientation,
      {
        pointer: { x: event.clientX, y: event.clientY },
        previousDock: activeDock,
        flippedSize: swappedSize,
      },
    );

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!moved) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < dragThreshold) {
          return;
        }
        moved = true;
        isBarDraggingRef.current = true;
      }
      const curSize = activeOrientation === bar.orientation ? initialSize : swappedSize;
      const flippedSize = activeOrientation === bar.orientation ? swappedSize : initialSize;
      const rawLeft = ev.clientX - offsetX;
      const rawTop = ev.clientY - offsetY;

      const nextSnapped = snapToolbarDrag(
        bar.id,
        rawLeft,
        rawTop,
        curSize,
        otherRects,
        window.innerWidth,
        window.innerHeight,
        chrome,
        activeOrientation,
        {
          pointer: { x: ev.clientX, y: ev.clientY },
          previousDock: activeDock,
          flippedSize,
        },
      );

      // If orientation flipped once at a wall, re-anchor grip smoothly under the pointer
      if (nextSnapped.orientation !== activeOrientation) {
        activeOrientation = nextSnapped.orientation;
        offsetX = activeOrientation === 'vertical' ? Math.round(flippedSize.width / 2) : 14;
        offsetY = activeOrientation === 'vertical' ? 14 : Math.round(flippedSize.height / 2);
      }
      activeDock = nextSnapped.dock;
      lastSnapped = nextSnapped;

      setBarDrag({
        barId: bar.id,
        left: lastSnapped.left,
        top: lastSnapped.top,
        orientation: lastSnapped.orientation,
        snapGuide: lastSnapped.snapGuide,
      });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      isBarDraggingRef.current = false;
      suppressContextUntilRef.current = performance.now() + 500;
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setBarDrag(null);
      if (moved) {
        moveToolbar(bar.id, {
          dock: lastSnapped.dock,
          x: lastSnapped.x,
          y: lastSnapped.y,
          orientation: lastSnapped.orientation,
          centered: lastSnapped.centered,
        });
      } else if (options?.openMenuOnTap && ev.type !== 'pointercancel') {
        openContextMenuAt(ev.clientX, ev.clientY, buildToolbarMenuItems(bar), bar.id);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Hit-test which toolbar (including TouchKeysBar) & slot index the pointer is over during item dragging
  const computeDropTarget = (x: number, y: number): { toolbarId: string; index: number } | null => {
    for (const bar of toolbars) {
      const el = barElsRef.current.get(bar.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const pad = 10;
      if (x < rect.left - pad || x > rect.right + pad || y < rect.top - pad || y > rect.bottom + pad) {
        continue;
      }
      const itemNodes = Array.from(el.querySelectorAll<HTMLElement>('[data-tb-item-idx]'));
      const vertical = bar.orientation === 'vertical';
      let index = itemNodes.length;
      for (let i = 0; i < itemNodes.length; i += 1) {
        const r = itemNodes[i].getBoundingClientRect();
        const mid = vertical ? r.top + r.height / 2 : r.left + r.width / 2;
        if ((vertical ? y : x) < mid) {
          index = i;
          break;
        }
      }
      return { toolbarId: bar.id, index };
    }
    // Also hit-test TouchKeysBar so any tool/key/divider can be dropped onto it seamlessly
    const touchBar = document.querySelector<HTMLElement>('[data-toolbar-id="touch-keys"]');
    if (touchBar) {
      const rect = touchBar.getBoundingClientRect();
      const pad = 14;
      if (x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad) {
        const vertical = touchBar.dataset.toolbarOrientation === 'vertical';
        const nodes = Array.from(touchBar.querySelectorAll<HTMLElement>('[data-touchkey-idx]'));
        let index = nodes.length;
        for (let i = 0; i < nodes.length; i += 1) {
          const r = nodes[i]!.getBoundingClientRect();
          const mid = vertical ? r.top + r.height / 2 : r.left + r.width / 2;
          if ((vertical ? y : x) < mid) {
            index = i;
            break;
          }
        }
        return { toolbarId: 'touch-keys', index };
      }
    }
    return null;
  };

  // Global drag-to-reorganize and tear-off on all toolbars (works without Customize Mode!).
  // On pen/touch, dragging > 8px starts tear-off/reorder immediately and suppresses the
  // right-click context menu, while holding still without moving opens the context menu.
  const beginItemDrag = (source: ItemDragSource, event: ReactPointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const pointerId = event.pointerId;
    const isMouse = event.pointerType === 'mouse';
    const captureEl = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const startY = event.clientY;
    const isShiftItem =
      source.kind === 'toolbar-item' && source.item.kind === 'key' && source.item.keyId === 'shift';
    const isMenuCatalog = source.kind === 'catalog-tool';
    const isPenPointer = event.pointerType === 'pen';
    const pressStartMs = performance.now();
    let shiftWasLocked = false;
    if (isShiftItem && !customizing) {
      event.stopPropagation();
      event.preventDefault();
      shiftWasLocked = useTouchShiftStore.getState().locked;
      if (!isPenPointer && !shiftWasLocked) {
        useTouchShiftStore.getState().setHeld(true);
      }
    }
    let lastX = startX;
    let lastY = startY;
    let started = false;
    let scrollLocked = false;
    let scrollPrevY = startY;
    let lastManualScrollTop: number | null = null;
    let currentDrop: { toolbarId: string; index: number } | null = null;
    let dropReady = false;
    let lastTargetKey = '__init__';
    let holdTimer: number | null = null;
    let settleTimer: number | null = null;

    const targetKeyFor = (drop: { toolbarId: string; index: number } | null) =>
      drop ? `${drop.toolbarId}:${drop.index}` : 'canvas';

    const syncTouchKeysDrop = (drop: { toolbarId: string; index: number } | null) => {
      const canDropOnTouchKeys =
        source.kind === 'catalog-tool' ||
        source.kind === 'catalog-divider' ||
        (source.kind === 'toolbar-item' && source.item.kind !== 'menu');
      useTouchKeysStore
        .getState()
        .setExternalDropIndex(
          canDropOnTouchKeys && drop?.toolbarId === 'touch-keys' ? drop.index : null,
        );
    };

    const scheduleSettle = (drop: { toolbarId: string; index: number } | null, x: number, y: number) => {
      syncTouchKeysDrop(drop);
      const key = targetKeyFor(drop);
      if (key !== lastTargetKey) {
        lastTargetKey = key;
        dropReady = false;
        if (settleTimer !== null) window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(() => {
          settleTimer = null;
          dropReady = true;
          setItemDrag({ source, x: lastX, y: lastY, dropTarget: currentDrop, dropReady: true });
        }, customizing ? 60 : 120);
      }
      setItemDrag({ source, x, y, dropTarget: drop, dropReady });
    };

    const activateDrag = (x: number, y: number) => {
      if (started) return;
      if (isShiftItem) useTouchShiftStore.getState().setHeld(false);
      started = true;
      isItemDraggingRef.current = true;
      suppressClickUntilRef.current = performance.now() + 400;
      suppressContextUntilRef.current = performance.now() + 1000;
      setContextMenu(null);
      try {
        captureEl.setPointerCapture(pointerId);
      } catch {
        // ignore
      }
      currentDrop = computeDropTarget(x, y);
      scheduleSettle(currentDrop, x, y);
    };

    // Only use stationary hold-to-drag on mouse for pinned toolbar items;
    // dropdown catalog items require a sideways drag so vertical scrolling never tears off.
    if (isMouse && !customizing && !isShiftItem && !isMenuCatalog) {
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        activateDrag(lastX, lastY);
      }, 240);
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const dist = Math.hypot(dx, dy);
      if (!started) {
        if (scrollLocked) {
          suppressContextUntilRef.current = performance.now() + 800;
          const menuEl = menuPanelRef.current;
          if (menuEl && ev.pointerType === 'pen' && menuEl.scrollHeight > menuEl.clientHeight + 1) {
            const nativeMoved =
              lastManualScrollTop !== null && Math.abs(menuEl.scrollTop - lastManualScrollTop) > 0.5;
            if (!nativeMoved) {
              menuEl.scrollTop -= ev.clientY - scrollPrevY;
              lastManualScrollTop = menuEl.scrollTop;
            }
          }
          scrollPrevY = ev.clientY;
          return;
        }
        if (isMenuCatalog && !isMouse) {
          const intent = classifyMenuDragIntent(dx, dy, customizing);
          if (intent === 'pending') return;
          if (intent === 'scroll') {
            scrollLocked = true;
            scrollPrevY = ev.clientY;
            suppressContextUntilRef.current = performance.now() + 800;
            const menuEl = menuPanelRef.current;
            if (menuEl && ev.pointerType === 'pen' && menuEl.scrollHeight > menuEl.clientHeight + 1) {
              menuEl.scrollTop -= dy;
              lastManualScrollTop = menuEl.scrollTop;
            }
            return;
          }
        } else {
          const threshold = isShiftItem && !customizing ? 14 : customizing ? 6 : isMenuCatalog ? 8 : isMouse ? 10 : 8;
          if (dist < threshold) return;
        }
        if (isShiftItem && !customizing && useTouchShiftStore.getState().crosshair) return;
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
        activateDrag(ev.clientX, ev.clientY);
        return;
      }
      suppressContextUntilRef.current = performance.now() + 800;
      currentDrop = computeDropTarget(ev.clientX, ev.clientY);
      scheduleSettle(currentDrop, ev.clientX, ev.clientY);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (isShiftItem) {
        const wasUsed = useTouchShiftStore.getState().usedWhileHeld;
        const heldMs = performance.now() - pressStartMs;
        useTouchShiftStore.getState().setHeld(false);
        if (!started && !customizing && ev.type !== 'pointercancel') {
          if (isPenPointer) {
            useTouchShiftStore.getState().toggleLocked();
          } else if (shiftWasLocked) {
            useTouchShiftStore.getState().unlock();
          } else if (!wasUsed && heldMs < 260) {
            useTouchShiftStore.getState().setLocked(true);
          }
        }
      }
      if (holdTimer !== null) window.clearTimeout(holdTimer);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      useTouchKeysStore.getState().setExternalDropIndex(null);
      if (!started) {
        if (scrollLocked) suppressClickUntilRef.current = performance.now() + 300;
        return;
      }
      isItemDraggingRef.current = false;
      suppressClickUntilRef.current = performance.now() + 300;
      suppressContextUntilRef.current = performance.now() + 500;
      setItemDrag(null);
      if (ev.type === 'pointercancel') return;
      if (source.kind === 'catalog-tool') setOpenMenu(null);

      // Require the slide-in settle confirmation outside Customize Mode so brief brushes cancel safely.
      // Catalog drags pulled out of a dropdown menu are explicit, so commit them on release right away.
      if (!dropReady && !customizing && source.kind !== 'catalog-tool') return;

      const drop = currentDrop;
      if (source.kind === 'catalog-tool') {
        if (drop?.toolbarId === 'touch-keys') {
          useTouchKeysStore.getState().insertItem({ kind: 'tool', toolId: source.toolId }, drop.index);
        } else if (drop) {
          insertItem(drop.toolbarId, { kind: 'tool', toolId: source.toolId }, drop.index);
        } else {
          popOutTool(source.toolId, { x: ev.clientX - buttonSize / 2, y: ev.clientY - buttonSize / 2 });
        }
      } else if (source.kind === 'catalog-divider') {
        if (drop?.toolbarId === 'touch-keys') {
          useTouchKeysStore
            .getState()
            .insertItem({ kind: 'divider', id: `div_${Date.now().toString(36)}` }, drop.index);
        } else if (drop) {
          addDivider(drop.toolbarId, drop.index);
        } else {
          const firstId = toolbars[0]?.id;
          if (firstId) addDivider(firstId);
        }
      } else if (source.kind === 'toolbar-item') {
        if (drop?.toolbarId === 'touch-keys' && source.item.kind !== 'menu') {
          if (source.item.kind === 'tool') {
            useTouchKeysStore.getState().insertItem({ kind: 'tool', toolId: source.item.toolId }, drop.index);
          } else if (source.item.kind === 'key') {
            useTouchKeysStore.getState().insertItem({ kind: 'key', id: source.item.keyId }, drop.index);
          } else if (source.item.kind === 'divider') {
            useTouchKeysStore.getState().insertItem({ kind: 'divider', id: source.item.id }, drop.index);
          }
          removeItem(source.toolbarId, source.index);
        } else if (drop && drop.toolbarId !== 'touch-keys') {
          moveItem(source.toolbarId, source.index, drop.toolbarId, drop.index);
        } else if (source.item.kind === 'menu' && source.item.menuId !== 'file') {
          const grp = groups[source.item.menuId];
          tearOffMenu(
            source.item.menuId,
            grp.tools.map((t) => t.id),
            { x: ev.clientX - buttonSize / 2, y: ev.clientY - buttonSize / 2 },
          );
        } else if (source.item.kind !== 'divider') {
          tearOffItem(source.toolbarId, source.index, {
            x: ev.clientX - buttonSize / 2,
            y: ev.clientY - buttonSize / 2,
          });
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const openContextMenuAt = (
    x: number,
    y: number,
    items: ContextMenuState['items'],
    toolbarSizeId?: string,
  ) => {
    const clampedX = Math.min(window.innerWidth - 224, Math.max(8, x));
    const clampedY = Math.min(window.innerHeight - (toolbarSizeId ? 280 : 240), Math.max(8, y));
    setContextMenu({ x: clampedX, y: clampedY, toolbarSizeId, items });
  };

  const renderMenuIcon = (menuId: ToolbarMenuId, size = iconSize): ReactNode => {
    switch (menuId) {
      case 'sketch':
        return <SketchMark size={size} />;
      case 'constraints':
        return <ConstraintsMark size={size} />;
      case 'solid':
        return <SolidMark size={size} />;
      case 'primitives':
        return <PrimitivesMark size={size} />;
      case 'construction':
        return <ToolsMark size={size} />;
      case 'plugins':
        return <Puzzle size={size} strokeWidth={1.8} />;
      case 'file':
        return <FileIcon size={size} />;
    }
  };

  const menuMeta = (menuId: ToolbarMenuId): { label: string; title: string; active: boolean; tint?: string } => {
    const isOpen = openMenu?.menuId === menuId;
    switch (menuId) {
      case 'sketch':
        return {
          label: t('toolbar.menu.sketch'),
          title: t('toolbar.menu.sketch'),
          active: inSketch || drawing || isOpen,
          tint: cssVar('palette-sketch'),
        };
      case 'constraints':
        return {
          label: t('toolbar.menu.constraints'),
          title: t('toolbar.menu.constraintsTitle'),
          active: constraintTool !== null || isOpen,
          tint: cssVar('palette-constraints'),
        };
      case 'solid':
        return {
          label: t('toolbar.menu.solid'),
          title: t('toolbar.menu.solid'),
          active: activeSection === 'Solid' || isOpen,
          tint: cssVar('palette-solid'),
        };
      case 'primitives':
        return {
          label: t('toolbar.menu.primitives'),
          title: t('toolbar.menu.primitivesTitle'),
          active: activeSection === 'Primitives' || isOpen,
          tint: cssVar('palette-primitives'),
        };
      case 'construction':
        return {
          label: t('toolbar.menu.construction'),
          title: t('toolbar.menu.constructionTitle'),
          active: activeSection === 'Construction' || variablesOpen || isOpen,
          tint: cssVar('palette-construction'),
        };
      case 'plugins':
        return {
          label: 'Plugins',
          title: 'Plugins',
          active: activeSection === 'Plugins' || pluginsOpen || isOpen,
          tint: cssVar('palette-plugins'),
        };
      case 'file':
        return {
          label: t('toolbar.menu.file'),
          title: t('toolbar.menu.fileTitle'),
          active: isOpen || (settingsOpen && settingsSection === 'import-export'),
        };
    }
  };

  const primaryBarId = toolbars.some((b) => b.id === 'main') ? 'main' : toolbars[0]?.id;

  // Compute smart position for open dropdown menu so it opens inward and never clips
  const computeMenuStyle = (menu: OpenMenuState): CSSProperties => {
    const vw = viewportSize.vw;
    const vh = viewportSize.vh;
    const menuWidth = menu.menuId === 'file' ? 200 : 230;
    const estHeight = Math.min(vh * 0.72, 420);

    let left = menu.anchor.left;
    let top = menu.anchor.bottom + 8;

    if (menu.dock === 'left') {
      left = menu.anchor.right + 8;
      top = menu.anchor.top;
    } else if (menu.dock === 'right') {
      left = menu.anchor.left - menuWidth - 8;
      top = menu.anchor.top;
    } else if (menu.dock === 'bottom' || menu.anchor.bottom + estHeight + 16 > vh) {
      top = Math.max(12, menu.anchor.top - estHeight - 8);
    }

    left = Math.max(8, Math.min(vw - menuWidth - 8, left));
    top = Math.max(8, Math.min(vh - 120, top));

    const draggingFromMenu = itemDrag?.source.kind === 'catalog-tool';
    const maxAvailHeight = Math.max(140, vh - top - 12);
    return {
      ...menuPanelStyle,
      position: 'fixed',
      left,
      top,
      minWidth: menuWidth,
      maxHeight: Math.min(Math.round(vh * 0.72), maxAvailHeight),
      overflowY: 'auto',
      scrollbarWidth: 'thin',
      scrollbarColor: 'var(--gcad-border-strong) transparent',
      touchAction: draggingFromMenu ? 'none' : 'pan-y',
      zIndex: surfaceZ,
      ...(draggingFromMenu ? { opacity: 0, pointerEvents: 'none' } : null),
    };
  };

  const menuItemTouchAction: CSSProperties['touchAction'] = 'pan-y';

  const activeGroup =
    openMenu && openMenu.menuId !== 'file' ? groups[openMenu.menuId] : null;

  if (workflowPreset === 'fusion') {
    return <FusionRibbon />;
  }

  return (
    <>
      <style>{`
        .gcad-toolbar-menu::-webkit-scrollbar { width: 5px; height: 5px; }
        .gcad-toolbar-menu::-webkit-scrollbar-track { background: transparent; }
        .gcad-toolbar-menu::-webkit-scrollbar-thumb {
          background: var(--gcad-border-strong);
          border-radius: 999px;
        }
        .gcad-toolbar-menu::-webkit-scrollbar-thumb:hover {
          background: var(--gcad-text-muted);
        }
      `}</style>

      {toolbars.map((bar) => {
        const barButtonSize = bar.buttonSize ?? buttonSize;
        const barIconScale = barButtonSize / 38;
        const barIconSize = Math.max(11, Math.round(18 * barIconScale));
        const barMenuPadX = Math.max(3, Math.round(8 * barIconScale));
        const barDividerLen = Math.max(10, Math.round(barButtonSize * 0.58));
        const isDraggingThis = barDrag?.barId === bar.id;
        const measured = measuredSizes[bar.id] ?? {
          width: bar.orientation === 'vertical' ? barButtonSize + 14 : bar.items.length * (barButtonSize + 8) + 28,
          height: bar.orientation === 'vertical' ? bar.items.length * (barButtonSize + 8) + 28 : barButtonSize + 10,
        };
        const resolved = resolveToolbarPosition(
          bar,
          measured,
          viewportSize.vw,
          viewportSize.vh,
          chrome,
          designBarBounds,
        );
        const orientation = isDraggingThis ? barDrag.orientation : resolved.orientation;
        const isVertical = orientation === 'vertical';
        const left = isDraggingThis ? barDrag.left : resolved.left;
        const top = isDraggingThis ? barDrag.top : resolved.top;
        const showSketchFinish = inSketch && bar.id === primaryBarId;

        const usePhoneFullWidth = chrome.phone && bar.dock === 'top' && bar.centered && !isDraggingThis;

        const containerStyle: CSSProperties = usePhoneFullWidth
          ? {
              position: 'fixed',
              top: chrome.toolbarTop,
              left: 6,
              right: 6,
              display: 'flex',
              justifyContent: 'center',
              zIndex: surfaceZ,
              pointerEvents: 'none',
            }
          : {
              position: 'fixed',
              left,
              top,
              zIndex: surfaceZ,
              userSelect: 'none',
            };

        return (
          <div
            key={bar.id}
            ref={(el) => {
              if (el) barElsRef.current.set(bar.id, el);
              else barElsRef.current.delete(bar.id);
            }}
            data-toolbar-id={bar.id}
            data-toolbar-dock={bar.dock}
            data-toolbar-orientation={orientation}
            style={containerStyle}
            onPointerDownCapture={raiseToolbar}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (isContextSuppressed()) return;
              openContextMenuAt(event.clientX, event.clientY, buildToolbarMenuItems(bar), bar.id);
            }}
          >
            <div
              role="toolbar"
              aria-label={bar.id === 'main' ? t('chrB.tb.aria.cadTools') : t('chrB.tb.aria.customToolbar')}
              onPointerDown={(event) => {
                if ((event.target as HTMLElement).closest('button, [data-tb-item-idx], [data-toolbar-grip]')) {
                  return;
                }
                beginBarDrag(bar, event);
              }}
              style={{
                display: 'inline-flex',
                flexDirection: isVertical ? 'column' : 'row',
                alignItems: 'center',
                flexWrap: 'wrap',
                justifyContent: 'flex-start',
                gap: chrome.phone ? 3 : Math.max(4, Math.round(6 * barIconScale)),
                padding: chrome.phone ? 3 : 4,
                boxSizing: 'border-box',
                maxWidth: usePhoneFullWidth ? '100%' : 'calc(100vw - 12px)',
                maxHeight: isVertical ? 'calc(100vh - 76px)' : undefined,
                pointerEvents: 'auto',
                touchAction: 'none',
                borderRadius: 10,
                border: `1px solid ${customizing || isDraggingThis ? cssVar('accent-border') : cssVar('border-strong')}`,
                background: cssVar('chrome'),
                boxShadow: isDraggingThis ? '0 10px 28px rgba(0,0,0,0.35)' : cssVar('shadow'),
              }}
            >
              {/* Always-draggable grip handle to move / dock / magnetically snap; tap for toolbar menu */}
              <div
                role="button"
                tabIndex={-1}
                aria-label={t('chrB.tb.aria.moveOrMenu')}
                title={t('toolbar.tip.dragMove')}
                data-toolbar-grip={bar.id}
                onPointerDown={(event) => beginBarDrag(bar, event, { openMenuOnTap: true })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: isVertical ? barButtonSize - 4 : 24,
                  height: isVertical ? 24 : barButtonSize - 4,
                  color: cssVar('text-faint'),
                  cursor: isDraggingThis ? 'grabbing' : 'grab',
                  touchAction: 'none',
                  borderRadius: 5,
                  flexShrink: 0,
                  opacity: customizing || isDraggingThis ? 0.95 : 0.7,
                }}
              >
                {isVertical ? <GripHorizontal size={14} /> : <GripVertical size={14} />}
              </div>

              {bar.items.map((item, idx) => {
                const isInternalDrop =
                  itemDrag?.dropTarget?.toolbarId === bar.id && itemDrag.dropTarget.index === idx;
                const isExternalDrop =
                  externalToolbarDrop?.toolbarId === bar.id && externalToolbarDrop.index === idx;
                const isDropBefore = isInternalDrop || isExternalDrop;
                const isDropReady = isExternalDrop || Boolean(itemDrag?.dropReady);
                const itemKey =
                  item.kind === 'menu'
                    ? `menu:${item.menuId}:${idx}`
                    : item.kind === 'tool'
                      ? `tool:${item.toolId}:${idx}`
                      : item.kind === 'key'
                        ? `key:${item.keyId}:${idx}`
                        : `div:${item.id}`;
                const custKey = `${bar.id}:${idx}`;
                const showRemoveBadge = customizing && hoveredCustomizeKey === custKey;

                const dropSlotBar = isDropBefore ? (
                  <div
                    aria-hidden="true"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: isVertical ? barButtonSize - 4 : isDropReady ? 14 : 4,
                      height: isVertical ? (isDropReady ? 14 : 4) : barButtonSize - 4,
                      transition: 'width 140ms ease, height 140ms ease, opacity 140ms ease',
                      opacity: isDropReady ? 1 : 0.45,
                      flexShrink: 0,
                    }}
                  >
                    <div
                      style={{
                        width: isVertical ? barButtonSize - 6 : 3,
                        height: isVertical ? 3 : barButtonSize - 6,
                        borderRadius: 2,
                        background: cssVar('accent'),
                        boxShadow: isDropReady ? `0 0 8px ${cssVar('accent')}` : undefined,
                      }}
                    />
                  </div>
                ) : null;

                if (item.kind === 'divider') {
                  return (
                    <div
                      key={itemKey}
                      data-tb-item-idx={idx}
                      onMouseEnter={() => customizing && setHoveredCustomizeKey(custKey)}
                      onMouseLeave={() => customizing && setHoveredCustomizeKey(null)}
                      onPointerDown={(ev) =>
                        beginItemDrag(
                          {
                            kind: 'toolbar-item',
                            toolbarId: bar.id,
                            index: idx,
                            item,
                            label: t('chrB.tb.divider'),
                            icon: <span style={{ fontSize: 12, fontWeight: 700 }}>|</span>,
                          },
                          ev,
                        )
                      }
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (isContextSuppressed()) return;
                        openContextMenuAt(ev.clientX, ev.clientY, [
                          {
                            label: t('chrB.tb.removeDivider'),
                            icon: <Trash2 size={14} />,
                            danger: true,
                            onClick: () => removeItem(bar.id, idx),
                          },
                          {
                            label: customizing ? t('chrB.tb.finishCustomizing') : t('chrB.tb.customizeEllipsis'),
                            icon: <SlidersHorizontal size={14} />,
                            onClick: () => setCustomizing(!customizing),
                          },
                        ]);
                      }}
                      style={{
                        position: 'relative',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: customizing ? (isVertical ? '5px 0' : '0 5px') : isVertical ? '3px 0' : '0 3px',
                        cursor: customizing ? 'grab' : 'default',
                        touchAction: 'none',
                      }}
                    >
                      {dropSlotBar}
                      <div
                        aria-hidden="true"
                        style={{
                          width: isVertical ? barDividerLen : 1,
                          height: isVertical ? 1 : barDividerLen,
                          background: customizing ? cssVar('border-strong') : cssVar('border'),
                        }}
                      />
                      {showRemoveBadge ? (
                        <button
                          type="button"
                          aria-label={t('chrB.tb.aria.removeDivider')}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeItem(bar.id, idx);
                          }}
                          style={removeBadgeStyle}
                        >
                          <X size={9} />
                        </button>
                      ) : null}
                    </div>
                  );
                }

                if (item.kind === 'menu') {
                  const meta = menuMeta(item.menuId);
                  return (
                    <div
                      key={itemKey}
                      data-tb-item-idx={idx}
                      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      onMouseEnter={() => customizing && setHoveredCustomizeKey(custKey)}
                      onMouseLeave={() => customizing && setHoveredCustomizeKey(null)}
                    >
                      {dropSlotBar}
                      <button
                        type="button"
                        aria-label={meta.label}
                        aria-expanded={openMenu?.menuId === item.menuId && openMenu.toolbarId === bar.id}
                        title={meta.title}
                        onPointerDown={(ev) =>
                          beginItemDrag(
                            {
                              kind: 'toolbar-item',
                              toolbarId: bar.id,
                              index: idx,
                              item,
                              label: meta.label,
                              icon: renderMenuIcon(item.menuId),
                              color: meta.tint ? mutedCategoryColor(meta.tint) : undefined,
                            },
                            ev,
                          )
                        }
                        onClick={(ev) => {
                          if (performance.now() < suppressClickUntilRef.current) return;
                          const rect = ev.currentTarget.getBoundingClientRect();
                          setOpenMenu((prev) =>
                            prev && prev.toolbarId === bar.id && prev.menuId === item.menuId
                              ? null
                              : {
                                  toolbarId: bar.id,
                                  menuId: item.menuId,
                                  anchor: {
                                    left: rect.left,
                                    top: rect.top,
                                    right: rect.right,
                                    bottom: rect.bottom,
                                    width: rect.width,
                                    height: rect.height,
                                  },
                                  dock: bar.dock,
                                },
                          );
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          if (isContextSuppressed()) return;
                          const menuItems: ContextMenuState['items'] = [];
                          if (item.menuId !== 'file') {
                            const grp = groups[item.menuId];
                            menuItems.push({
                              label:
                                item.menuId === 'construction'
                                  ? t('chrB.tb.tearOffTools')
                                  : t('chrB.tb.tearOffSectionTools', { section: tSection(grp.section) }),
                              icon: <SquareArrowOutUpRight size={14} />,
                              onClick: () =>
                                tearOffMenu(
                                  item.menuId,
                                  grp.tools.map((t) => t.id),
                                  { x: ev.clientX, y: ev.clientY + 12 },
                                ),
                            });
                          }
                          menuItems.push({
                            label: t('chrB.tb.addDividerAfter'),
                            icon: <Plus size={14} />,
                            onClick: () => addDivider(bar.id, idx + 1),
                          });
                          menuItems.push({
                            label: customizing ? t('chrB.tb.finishCustomizing') : t('chrB.tb.customizeEllipsis'),
                            icon: <SlidersHorizontal size={14} />,
                            onClick: () => setCustomizing(!customizing),
                          });
                          if (bar.items.length > 1 || toolbars.length > 1) {
                            menuItems.push({
                              label: t('chrB.tb.removeFromToolbar'),
                              icon: <Trash2 size={14} />,
                              danger: true,
                              onClick: () => removeItem(bar.id, idx),
                            });
                          }
                          menuItems.push({
                            label: t('chrB.tb.resetAllToolbars'),
                            icon: <RotateCcw size={14} />,
                            onClick: () => resetToolbars(),
                          });
                          openContextMenuAt(ev.clientX, ev.clientY, menuItems);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 4,
                          height: barButtonSize,
                          padding: `0 ${barMenuPadX}px`,
                          borderRadius: 7,
                          cursor: customizing ? 'grab' : 'pointer',
                          touchAction: 'none',
                          color: meta.tint
                            ? meta.active
                              ? meta.tint
                              : mutedCategoryColor(meta.tint)
                            : meta.active
                              ? cssVar('accent')
                              : cssVar('text'),
                          background: meta.active ? cssVar('accent-soft') : 'transparent',
                          border: `1px solid ${meta.active ? cssVar('accent-border') : cssVar('border')}`,
                        }}
                      >
                        {renderMenuIcon(item.menuId, barIconSize)}
                        <span
                          style={{
                            display: 'inline-flex',
                            color: meta.active ? cssVar('accent') : cssVar('text-muted'),
                          }}
                        >
                          <Caret />
                        </span>
                      </button>
                      {showRemoveBadge && (bar.items.length > 1 || toolbars.length > 1) ? (
                        <button
                          type="button"
                          aria-label={t('chrB.tb.aria.removeItem', { label: meta.label })}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeItem(bar.id, idx);
                          }}
                          style={removeBadgeStyle}
                        >
                          <X size={9} />
                        </button>
                      ) : null}

                      {item.menuId === 'sketch' && showSketchFinish ? (
                        <div
                          style={{
                            display: 'inline-flex',
                            flexDirection: isVertical ? 'column' : 'row',
                            alignItems: 'center',
                            gap: chrome.phone ? 3 : 4,
                          }}
                        >
                          <button
                            type="button"
                            onClick={finishSketch}
                            title={t('ribbon.finishSketch')}
                            aria-label={t('ribbon.finishSketch')}
                            style={
                              chrome.phone || isVertical
                                ? {
                                    ...finishBtn,
                                    width: barButtonSize,
                                    height: barButtonSize,
                                    padding: 0,
                                    color: '#ffffff',
                                    background: '#16a34a',
                                    border: '1px solid #22c55e',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                  }
                                : {
                                    ...finishBtn,
                                    height: barButtonSize,
                                    color: '#ffffff',
                                    background: '#16a34a',
                                    border: '1px solid #22c55e',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    whiteSpace: 'nowrap',
                                  }
                            }
                          >
                            {chrome.phone || isVertical ? (
                              <Check size={Math.max(15, barIconSize)} strokeWidth={2.8} />
                            ) : (
                              t('ribbon.finishSketch')
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label={t('toolbar.tip.lookAtSketch')}
                            title={t('toolbar.tip.lookAtSketch')}
                            onClick={() => window.dispatchEvent(new CustomEvent('gcad:look-at-sketch'))}
                            style={{
                              ...finishBtn,
                              height: barButtonSize,
                              width: barButtonSize,
                              padding: 0,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <Eye size={Math.max(14, Math.round(16 * barIconScale))} />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                }

                if (item.kind === 'key') {
                  const spec = TOUCH_KEY_SPECS[item.keyId];
                  const isShift = spec.kind === 'shift';
                  const active = isShift
                    ? touchShiftHeld || touchShiftLocked
                    : spec.kind === 'numpad'
                      ? numpadOpen
                      : Boolean(
                          spec.toolId &&
                            ((drawing && spec.toolId === drawTool) ||
                              activeToolId === spec.toolId ||
                              constraintTool === spec.toolId),
                        );
                  const isEsc = spec.kind === 'esc';
                  const isEnter = spec.kind === 'enter';
                  const isPalette = spec.kind === 'palette';
                  const keyIcon = isShift ? (
                    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                      <ArrowBigUp size={barIconSize} strokeWidth={2.2} fill={active ? 'currentColor' : 'none'} />
                      {touchShiftLocked ? (
                        <span
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            top: -4,
                            right: -5,
                            width: 5,
                            height: 5,
                            borderRadius: '50%',
                            background: cssVar('accent'),
                            boxShadow: `0 0 6px ${cssVar('accent')}`,
                          }}
                        />
                      ) : null}
                    </span>
                  ) : spec.kind === 'numpad' ? (
                    <Calculator size={barIconSize} strokeWidth={2} />
                  ) : isEnter ? (
                    <CornerDownLeft size={barIconSize} strokeWidth={2.4} />
                  ) : (
                    <span
                      style={{
                        fontSize: Math.max(10, Math.round(11.5 * barIconScale)),
                        fontWeight: 700,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        lineHeight: 1,
                      }}
                    >
                      {spec.label}
                    </span>
                  );
                  return (
                    <div
                      key={itemKey}
                      data-tb-item-idx={idx}
                      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
                      onMouseEnter={() => customizing && setHoveredCustomizeKey(custKey)}
                      onMouseLeave={() => customizing && setHoveredCustomizeKey(null)}
                    >
                      {dropSlotBar}
                      <button
                        type="button"
                        aria-label={spec.title}
                        aria-pressed={spec.kind === 'tool' || spec.kind === 'numpad' || isShift ? active : undefined}
                        title={spec.title}
                        onMouseDown={(e) => e.preventDefault()}
                        onPointerDown={(ev) =>
                          beginItemDrag(
                            {
                              kind: 'toolbar-item',
                              toolbarId: bar.id,
                              index: idx,
                              item,
                              label: spec.label,
                              icon: keyIcon,
                            },
                            ev,
                          )
                        }
                        onClick={() => {
                          if (isShift) return;
                          if (performance.now() < suppressClickUntilRef.current) return;
                          if (!customizing) triggerTouchKeyAction(spec.id);
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          if (isShift && !customizing && ev.button !== 2) return;
                          if (isContextSuppressed()) return;
                          const menuItems: ContextMenuState['items'] = [];
                          if (bar.items.length > 1) {
                            menuItems.push({
                              label: t('chrB.tb.popOutNewToolbar'),
                              icon: <SquareArrowOutUpRight size={14} />,
                              onClick: () => tearOffItem(bar.id, idx, { x: ev.clientX, y: ev.clientY + 12 }),
                            });
                          }
                          menuItems.push({
                            label: t('chrB.tb.addDividerAfter'),
                            icon: <Plus size={14} />,
                            onClick: () => addDivider(bar.id, idx + 1),
                          });
                          menuItems.push({
                            label: t('chrB.tb.removeFromToolbar'),
                            icon: <Trash2 size={14} />,
                            danger: true,
                            onClick: () => removeItem(bar.id, idx),
                          });
                          menuItems.push({
                            label: customizing ? t('chrB.tb.finishCustomizing') : t('chrB.tb.customizeEllipsis'),
                            icon: <SlidersHorizontal size={14} />,
                            onClick: () => setCustomizing(!customizing),
                          });
                          openContextMenuAt(ev.clientX, ev.clientY, menuItems);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          minWidth: (isEnter || isShift) && !isVertical ? Math.round(barButtonSize * 1.35) : barButtonSize,
                          height: (isEnter || isShift) && isVertical ? Math.round(barButtonSize * 1.35) : barButtonSize,
                          padding: '0 4px',
                          borderRadius: 7,
                          cursor: customizing ? 'grab' : 'pointer',
                          touchAction: 'none',
                          WebkitTouchCallout: 'none',
                          color: active
                            ? cssVar('accent')
                            : isEnter || isShift || isPalette
                              ? cssVar('accent')
                              : isEsc
                                ? cssVar('danger')
                                : cssVar('text'),
                          background: active
                            ? cssVar('accent-soft')
                            : isEnter
                              ? `color-mix(in srgb, ${cssVar('accent')} 18%, ${cssVar('section-bg')})`
                              : isPalette
                                ? `color-mix(in srgb, ${cssVar('accent')} 10%, transparent)`
                                : 'transparent',
                          border: `1px solid ${
                            active || isEnter
                              ? cssVar('accent-border-strong')
                              : isPalette
                                ? cssVar('accent-border')
                                : isEsc
                                  ? cssVar('danger-border')
                                  : cssVar('border')
                          }`,
                        }}
                      >
                        {keyIcon}
                      </button>
                      {showRemoveBadge ? (
                        <button
                          type="button"
                          aria-label={t('chrB.tb.aria.removeItem', { label: spec.label })}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            removeItem(bar.id, idx);
                          }}
                          style={removeBadgeStyle}
                        >
                          <X size={9} />
                        </button>
                      ) : null}
                    </div>
                  );
                }

                // Pinned icon-only CAD tool button
                const entry = toolsById.get(item.toolId);
                if (!entry) return null;
                const { tool, color } = entry;
                const active =
                  (drawing && tool.id === drawTool) ||
                  activeToolId === tool.id ||
                  constraintTool === tool.id;
                const isHistoryDisabled =
                  (tool.id === 'edit:undo' && !canUndo) ||
                  (tool.id === 'edit:redo' && !canRedo);
                const localizedLabel = tTool(tool.id, tool.label);
                const tooltip = tool.shortcut ? `${localizedLabel} (${tool.shortcut})` : localizedLabel;

                return (
                  <div
                    key={itemKey}
                    data-tb-item-idx={idx}
                    style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}
                    onMouseEnter={() => customizing && setHoveredCustomizeKey(custKey)}
                    onMouseLeave={() => customizing && setHoveredCustomizeKey(null)}
                  >
                    {dropSlotBar}
                    <button
                      type="button"
                      aria-label={localizedLabel}
                      aria-pressed={active}
                      aria-disabled={!customizing && isHistoryDisabled ? true : undefined}
                      title={tooltip}
                      data-pinned-tool={tool.id}
                      onPointerDown={(ev) =>
                        beginItemDrag(
                          {
                            kind: 'toolbar-item',
                            toolbarId: bar.id,
                            index: idx,
                            item,
                            label: localizedLabel,
                            icon: tool.icon,
                            color,
                          },
                          ev,
                        )
                      }
                      onClick={() => {
                        if (performance.now() < suppressClickUntilRef.current) return;
                        if (!customizing && !isHistoryDisabled) runTool(tool);
                      }}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (isContextSuppressed()) return;
                        const menuItems: ContextMenuState['items'] = [];
                        if (bar.items.length > 1) {
                          menuItems.push({
                            label: t('chrB.tb.popOutNewToolbar'),
                            icon: <SquareArrowOutUpRight size={14} />,
                            onClick: () => tearOffItem(bar.id, idx, { x: ev.clientX, y: ev.clientY + 12 }),
                          });
                        }
                        menuItems.push({
                          label: t('chrB.tb.addDividerAfter'),
                          icon: <Plus size={14} />,
                          onClick: () => addDivider(bar.id, idx + 1),
                        });
                        menuItems.push({
                          label: t('chrB.tb.removeFromToolbar'),
                          icon: <Trash2 size={14} />,
                          danger: true,
                          onClick: () => removeItem(bar.id, idx),
                        });
                        menuItems.push({
                          label: customizing ? t('chrB.tb.finishCustomizing') : t('chrB.tb.customizeEllipsis'),
                          icon: <SlidersHorizontal size={14} />,
                          onClick: () => setCustomizing(!customizing),
                        });
                        openContextMenuAt(ev.clientX, ev.clientY, menuItems);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: barButtonSize,
                        height: barButtonSize,
                        padding: 0,
                        borderRadius: 7,
                        cursor: customizing ? 'grab' : isHistoryDisabled ? 'default' : 'pointer',
                        touchAction: 'none',
                        color: active ? color : mutedCategoryColor(color),
                        background: active ? cssVar('accent-soft') : 'transparent',
                        border: `1px solid ${active ? cssVar('accent-border') : cssVar('border')}`,
                        opacity: !customizing && isHistoryDisabled ? 0.36 : 1,
                        transform: barIconScale !== 1 ? `scale(1)` : undefined,
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          transform: Math.abs(barIconScale - 1) > 0.04 ? `scale(${barIconScale.toFixed(2)})` : undefined,
                        }}
                      >
                        {tool.icon}
                      </span>
                    </button>
                    {showRemoveBadge ? (
                      <button
                        type="button"
                        aria-label={t('chrB.tb.aria.removeItem', { label: localizedLabel })}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeItem(bar.id, idx);
                        }}
                        style={removeBadgeStyle}
                      >
                        <X size={9} />
                      </button>
                    ) : null}
                  </div>
                );
              })}

              {/* End-of-toolbar drop slot indicator */}
              {(itemDrag?.dropTarget?.toolbarId === bar.id && itemDrag.dropTarget.index >= bar.items.length) ||
              (externalToolbarDrop?.toolbarId === bar.id && externalToolbarDrop.index >= bar.items.length) ? (
                <div
                  aria-hidden="true"
                  style={{
                    width: isVertical ? barButtonSize - 4 : 3,
                    height: isVertical ? 3 : barButtonSize - 4,
                    borderRadius: 2,
                    background: cssVar('accent'),
                    boxShadow: `0 0 8px ${cssVar('accent')}`,
                    flexShrink: 0,
                  }}
                />
              ) : null}
              {customizing ? (
                <button
                  type="button"
                  aria-label={t('chrB.tb.aria.addButton')}
                  title={t('toolbar.tip.addButton')}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setAddPicker((prev) =>
                      prev?.toolbarId === bar.id
                        ? null
                        : {
                            toolbarId: bar.id,
                            anchor: {
                              left: rect.left,
                              top: rect.top,
                              right: rect.right,
                              bottom: rect.bottom,
                            },
                          },
                    );
                  }}
                  style={{
                    width: barButtonSize,
                    height: barButtonSize,
                    padding: 0,
                    borderRadius: 7,
                    border: `1px dashed ${addPicker?.toolbarId === bar.id ? cssVar('accent') : cssVar('border-strong')}`,
                    background: addPicker?.toolbarId === bar.id ? cssVar('accent-soft') : 'transparent',
                    color: addPicker?.toolbarId === bar.id ? cssVar('accent') : cssVar('text-muted'),
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <Plus size={15} />
                </button>
              ) : null}
            </div>
          </div>
        );
      })}

      {customizing && addPicker ? (() => {
        const targetBar = toolbars.find((b) => b.id === addPicker.toolbarId);
        if (!targetBar) return null;
        return (
          <ToolbarAddPicker
            anchor={addPicker.anchor}
            hasKey={(keyId) => targetBar.items.some((it) => it.kind === 'key' && it.keyId === keyId)}
            hasTool={(toolId) =>
              toolId === 'menu:plugins'
                ? targetBar.items.some((it) => it.kind === 'menu' && it.menuId === 'plugins')
                : targetBar.items.some((it) => it.kind === 'tool' && it.toolId === toolId)
            }
            onToggleKey={(keyId) => {
              const idx = targetBar.items.findIndex((it) => it.kind === 'key' && it.keyId === keyId);
              if (idx >= 0) {
                removeItem(targetBar.id, idx);
              } else {
                insertItem(targetBar.id, { kind: 'key', keyId }, targetBar.items.length);
              }
            }}
            onToggleTool={(toolId) => {
              if (toolId === 'menu:plugins') {
                const idx = targetBar.items.findIndex((it) => it.kind === 'menu' && it.menuId === 'plugins');
                if (idx >= 0) {
                  removeItem(targetBar.id, idx);
                } else {
                  insertItem(targetBar.id, { kind: 'menu', menuId: 'plugins' }, targetBar.items.length);
                }
                return;
              }
              const idx = targetBar.items.findIndex((it) => it.kind === 'tool' && it.toolId === toolId);
              if (idx >= 0) {
                removeItem(targetBar.id, idx);
              } else {
                insertItem(targetBar.id, { kind: 'tool', toolId }, targetBar.items.length);
              }
            }}
            onClose={() => setAddPicker(null)}
          />
        );
      })() : null}

      {/* Fallback Finish Sketch bar if the user removed the Sketch dropdown from the primary toolbar */}
      {inSketch && !toolbars.some((b) => b.id === primaryBarId && b.items.some((i) => i.kind === 'menu' && i.menuId === 'sketch')) ? (
        <div
          style={{
            position: 'fixed',
            top: chrome.toolbarTop + buttonSize + 18,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 82,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: 4,
            borderRadius: 10,
            border: `1px solid ${cssVar('accent-border')}`,
            background: cssVar('chrome'),
            boxShadow: cssVar('shadow'),
          }}
        >
          <button
            type="button"
            onClick={finishSketch}
            title={t('ribbon.finishSketch')}
            aria-label={t('ribbon.finishSketch')}
            style={
              chrome.phone
                ? {
                    ...finishBtn,
                    width: buttonSize,
                    height: buttonSize,
                    padding: 0,
                    color: '#ffffff',
                    background: '#16a34a',
                    border: '1px solid #22c55e',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }
                : {
                    ...finishBtn,
                    height: buttonSize,
                    color: '#ffffff',
                    background: '#16a34a',
                    border: '1px solid #22c55e',
                  }
            }
          >
            {chrome.phone ? <Check size={Math.max(15, iconSize)} strokeWidth={2.8} /> : t('ribbon.finishSketch')}
          </button>
          <button
            type="button"
            aria-label={t('toolbar.tip.lookAtSketch')}
            title={t('toolbar.tip.lookAtSketch')}
            onClick={() => window.dispatchEvent(new CustomEvent('gcad:look-at-sketch'))}
            style={{
              ...finishBtn,
              height: buttonSize,
              width: buttonSize,
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Eye size={16} />
          </button>
        </div>
      ) : null}

      {/* Open File Dropdown — New → bring-in/make (colored) → export */}
      {openMenu?.menuId === 'file' ? (
        <div
          ref={menuPanelRef}
          role="menu"
          aria-label={t('toolbar.menu.file')}
          className="gcad-toolbar-menu"
          style={computeMenuStyle(openMenu)}
          onPointerDownCapture={raiseToolbar}
        >
          {(
            [
              { id: 'file:new-part', dividerAfter: true },
              { id: 'file:import' },
              { id: 'file:insert' },
              { id: 'file:fusion-library' },
              { id: 'file:assets' },
              { id: 'appearance' },
              { id: 'file:plugins' },
              { id: 'file:print-profiles' },
              { id: 'file:print', dividerAfter: true },
              { id: 'file:export-krno' },
              { id: 'file:export' },
            ] as Array<{ id: string; dividerAfter?: boolean }>
          ).map(({ id, dividerAfter }) => {
            const entry = toolsById.get(id);
            if (!entry) return null;
            return (
              <div key={id} style={{ display: 'contents' }}>
                <MenuItem
                  compact={false}
                  onPointerDown={(ev) =>
                    beginItemDrag(
                      {
                        kind: 'catalog-tool',
                        toolId: id,
                        label: tTool(entry.tool.id, entry.tool.label),
                        icon: entry.tool.icon,
                        color: entry.color,
                      },
                      ev,
                    )
                  }
                  onClick={() => {
                    if (performance.now() < suppressClickUntilRef.current) return;
                    if (!customizing) {
                      setOpenMenu(null);
                      entry.tool.start();
                    }
                  }}
                  style={{
                    touchAction: menuItemTouchAction,
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                  }}
                >
                  {entry.tool.icon}
                  <span>{tTool(entry.tool.id, entry.tool.label)}</span>
                </MenuItem>
                {dividerAfter ? <div style={menuDividerStyle} /> : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Open Tool Category Dropdown */}
      {activeGroup && openMenu && openMenu.menuId !== 'file' ? (
        <div
          ref={menuPanelRef}
          role="menu"
          aria-label={openMenu.menuId === 'construction' ? t('toolbar.menu.construction') : t('chrB.ribbon.aria.groupTools', { title: tSection(activeGroup.section) })}
          className="gcad-toolbar-menu"
          style={computeMenuStyle(openMenu)}
          onPointerDownCapture={raiseToolbar}
        >
          {activeGroup.tools.map((tool, index) => {
            const active =
              (drawing && tool.id === drawTool) ||
              activeToolId === tool.id ||
              constraintTool === tool.id;
            const color = toolsById.get(tool.id)?.color ?? cssVar('palette-sketch');
            // Blue analysis strip starts at Measure — Variables lives here with those tools.
            const showBlueStripStart =
              openMenu.menuId === 'construction' && tool.id === 'measure' && index >= 0;
            return (
              <div key={tool.id} style={{ display: 'contents' }}>
                {showBlueStripStart ? (
                  <>
                    {index > 0 ? (
                      <div style={{ height: 1, background: cssVar('divider'), margin: '4px 6px' }} />
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      aria-label={t('chrB.menu.variables')}
                      aria-pressed={variablesOpen}
                      onMouseEnter={() => setHoveredItemId('variables')}
                      onMouseLeave={() => setHoveredItemId(null)}
                      onPointerDown={(ev) =>
                        beginItemDrag(
                          {
                            kind: 'catalog-tool',
                            toolId: 'variables',
                            label: t('chrB.menu.variables'),
                            icon: <FxMark size={15} />,
                            color: cssVar('palette-analysis'),
                          },
                          ev,
                        )
                      }
                      onClick={() => {
                        if (performance.now() < suppressClickUntilRef.current) return;
                        if (!customizing) {
                          setOpenMenu(null);
                          useVariablesWindow.getState().show();
                        }
                      }}
                      style={{
                        ...menuItemBtn(variablesOpen, false, hoveredItemId === 'variables'),
                        borderLeft: `3px solid ${cssVar('palette-analysis')}`,
                        paddingLeft: 8,
                        cursor: customizing ? 'grab' : 'pointer',
                        touchAction: menuItemTouchAction,
                        userSelect: 'none',
                        WebkitUserSelect: 'none',
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          color: cssVar('palette-analysis'),
                          flex: 'none',
                        }}
                      >
                        <FxMark size={15} />
                      </span>
                      <span style={{ flex: 1 }}>{t('chrB.menu.variables')}</span>
                    </button>
                  </>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  aria-pressed={active}
                  onMouseEnter={() => setHoveredItemId(tool.id)}
                  onMouseLeave={() => setHoveredItemId(null)}
                  onPointerDown={(ev) =>
                    beginItemDrag(
                      {
                        kind: 'catalog-tool',
                        toolId: tool.id,
                        label: tTool(tool.id, tool.label),
                        icon: tool.icon,
                        color,
                      },
                      ev,
                    )
                  }
                  onClick={() => {
                    if (performance.now() < suppressClickUntilRef.current) return;
                    if (!customizing) runTool(tool);
                  }}
                  onContextMenu={(ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    openContextMenuAt(ev.clientX, ev.clientY, [
                      {
                        label: t('chrB.tb.pinToMain'),
                        icon: <Pin size={14} />,
                        onClick: () => {
                          pinToolToMain(tool.id);
                          setOpenMenu(null);
                        },
                      },
                      {
                        label: t('chrB.tb.popOutNewToolbar'),
                        icon: <SquareArrowOutUpRight size={14} />,
                        onClick: () => {
                          popOutTool(tool.id, { x: ev.clientX + 12, y: ev.clientY });
                          setOpenMenu(null);
                        },
                      },
                      {
                        label: customizing ? t('chrB.tb.finishCustomizing') : t('chrB.tb.customizeEllipsis'),
                        icon: <SlidersHorizontal size={14} />,
                        onClick: () => setCustomizing(!customizing),
                      },
                    ]);
                  }}
                  style={{
                    ...menuItemBtn(active, false, hoveredItemId === tool.id),
                    borderLeft: `3px solid ${color}`,
                    paddingLeft: 8,
                    cursor: customizing ? 'grab' : 'pointer',
                    touchAction: menuItemTouchAction,
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', color, flex: 'none' }}>
                    {tool.icon}
                  </span>
                  <span style={{ flex: 1 }}>{tTool(tool.id, tool.label)}</span>
                  {customizing ? (
                    <span style={{ fontSize: 10, color: cssVar('text-faint') }}>{t('chrB.tb.drag')}</span>
                  ) : tool.pluginId || tool.shortcut ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' }}>
                      {tool.pluginId ? (() => {
                        const pRec = pluginRecords.find((r) => r.id === tool.pluginId);
                        const isInHouse = Boolean(pRec?.builtIn);
                        const badgeHot = hoveredPluginBadgeId === tool.pluginId;
                        return (
                          <span
                            role="button"
                            tabIndex={-1}
                            title={`Plugin: ${tool.label} — click to open in Plugins editor`}
                            aria-label={`Edit ${tool.label} plugin`}
                            onMouseEnter={() => setHoveredPluginBadgeId(tool.pluginId!)}
                            onMouseLeave={() => setHoveredPluginBadgeId((cur) => (cur === tool.pluginId ? null : cur))}
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              ev.preventDefault();
                              setHoveredPluginBadgeId(null);
                              setOpenMenu(null);
                              usePluginsWindow.getState().show(tool.pluginId!);
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: 19,
                              height: 19,
                              borderRadius: 4,
                              background: badgeHot
                                ? `color-mix(in srgb, ${cssVar('palette-plugins')} 22%, ${cssVar('section-bg')})`
                                : cssVar('section-bg'),
                              color: badgeHot || !isInHouse ? cssVar('palette-plugins') : cssVar('text-muted'),
                              opacity: badgeHot || !isInHouse ? 1 : 0.6,
                              border: badgeHot
                                ? `1px solid color-mix(in srgb, ${cssVar('palette-plugins')} 65%, transparent)`
                                : `1px solid ${cssVar('border')}`,
                              transition: 'background 100ms ease, border-color 100ms ease, color 100ms ease, opacity 100ms ease',
                              cursor: 'pointer',
                            }}
                          >
                            <Puzzle size={11} strokeWidth={2} />
                          </span>
                        );
                      })() : null}
                      {tool.shortcut ? (
                        <kbd
                          style={{
                            fontFamily: 'ui-monospace, monospace',
                            fontSize: 10.5,
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: cssVar('section-bg'),
                            color: cssVar('text-faint'),
                            border: `1px solid ${cssVar('border')}`,
                          }}
                        >
                          {tool.shortcut}
                        </kbd>
                      ) : null}
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })}
          {/* Manage Plugins shortcut at the bottom of the Plugins dropdown */}
          {openMenu.menuId === 'plugins' ? (
            <>
              {activeGroup.tools.length > 0 ? (
                <div style={{ height: 1, background: cssVar('divider'), margin: '4px 6px' }} />
              ) : null}
              <button
                type="button"
                role="menuitem"
                aria-label="Open Plugins"
                aria-pressed={pluginsOpen}
                onMouseEnter={() => setHoveredItemId('__manage_plugins__')}
                onMouseLeave={() => setHoveredItemId(null)}
                onClick={() => {
                  setOpenMenu(null);
                  usePluginsWindow.getState().show();
                }}
                style={{
                  ...menuItemBtn(pluginsOpen, hoveredItemId === '__manage_plugins__', false),
                  cursor: 'pointer',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: cssVar('palette-plugins'),
                    flex: 'none',
                  }}
                >
                  <Puzzle size={14} strokeWidth={1.8} />
                </span>
                <span style={{ flex: 1, textAlign: 'left' }}>Plugins…</span>
              </button>
            </>
          ) : null}
          {/* Fallback if measure/analysis tools were removed from the catalog */}
          {openMenu.menuId === 'construction' &&
          !activeGroup.tools.some((t) => t.id === 'measure') ? (
            <>
              <div style={{ height: 1, background: cssVar('divider'), margin: '4px 6px' }} />
              <button
                type="button"
                role="menuitem"
                aria-label={t('chrB.menu.variables')}
                aria-pressed={variablesOpen}
                onClick={() => {
                  setOpenMenu(null);
                  useVariablesWindow.getState().show();
                }}
                style={{
                  ...menuItemBtn(variablesOpen, false, false),
                  borderLeft: `3px solid ${cssVar('palette-analysis')}`,
                  paddingLeft: 8,
                  cursor: 'pointer',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    color: cssVar('palette-analysis'),
                    flex: 'none',
                  }}
                >
                  <FxMark size={15} />
                </span>
                <span style={{ flex: 1 }}>{t('chrB.menu.variables')}</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {/* Magnetic snap guide line while dragging a toolbar */}
      {barDrag?.snapGuide ? (
        <div
          aria-hidden="true"
          style={
            barDrag.snapGuide.axis === 'x'
              ? {
                  position: 'fixed',
                  left: Math.round(barDrag.snapGuide.pos) - 1,
                  top: Math.round(barDrag.snapGuide.start),
                  width: 2,
                  height: Math.max(12, Math.round(barDrag.snapGuide.end - barDrag.snapGuide.start)),
                  background: cssVar('accent'),
                  borderRadius: 2,
                  pointerEvents: 'none',
                  zIndex: surfaceZ + 1,
                  boxShadow: `0 0 8px ${cssVar('accent')}`,
                }
              : {
                  position: 'fixed',
                  left: Math.round(barDrag.snapGuide.start),
                  top: Math.round(barDrag.snapGuide.pos) - 1,
                  width: Math.max(12, Math.round(barDrag.snapGuide.end - barDrag.snapGuide.start)),
                  height: 2,
                  background: cssVar('accent'),
                  borderRadius: 2,
                  pointerEvents: 'none',
                  zIndex: surfaceZ + 1,
                  boxShadow: `0 0 8px ${cssVar('accent')}`,
                }
          }
        />
      ) : null}

      {/* Customize Mode moveable tool window */}
      {customizing ? (
        <ToolHudShell
          category="solid"
          toolId="customize-toolbars"
          title={t('toolbar.tip.customize')}
          autoHeight
          onClose={() => {
            setSizeOpen(false);
            setCustomizing(false);
          }}
          closeLabel={t('chrB.tb.doneCustomizing')}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '2px 2px 0',
              minWidth: chrome.phone ? 210 : 250,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                title={t('toolbar.tip.addDivider')}
                onPointerDown={(ev) => beginItemDrag({ kind: 'catalog-divider', label: t('chrB.tb.divider') }, ev)}
                onClick={() => {
                  if (primaryBarId) addDivider(primaryBarId);
                }}
                style={customizePillBtn}
              >
                <Plus size={12} />
                <span>{t('chrB.tb.divider')}</span>
              </button>
              <button
                type="button"
                aria-expanded={sizeOpen}
                onClick={() => setSizeOpen((v) => !v)}
                style={{
                  ...customizePillBtn,
                  ...(sizeOpen
                    ? {
                        background: cssVar('accent-soft'),
                        borderColor: cssVar('accent-border'),
                        color: cssVar('accent'),
                      }
                    : null),
                }}
              >
                {t('chrB.tb.size')}
              </button>
              <button
                type="button"
                onClick={() => resetToolbars()}
                style={customizePillBtn}
              >
                <RotateCcw size={12} />
                <span>{t('common.reset')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSizeOpen(false);
                  setCustomizing(false);
                }}
                style={{
                  ...customizePillBtn,
                  marginLeft: 'auto',
                  background: cssVar('accent'),
                  color: cssVar('accent-contrast'),
                  borderColor: cssVar('accent'),
                  fontWeight: 600,
                }}
              >
                {t('common.done')}
              </button>
            </div>
            {sizeOpen ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  paddingTop: 6,
                  borderTop: `1px solid ${cssVar('divider')}`,
                }}
              >
                <input
                  type="range"
                  aria-label={t('chrB.tb.aria.buttonSize')}
                  min={MIN_TOOLBAR_BUTTON_SIZE}
                  max={MAX_TOOLBAR_BUTTON_SIZE}
                  step={1}
                  value={storedButtonSize}
                  onChange={(e) => setButtonSize(Number(e.target.value))}
                  style={{ flex: 1, minWidth: 110, accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: cssVar('text'),
                    fontVariantNumeric: 'tabular-nums',
                    minWidth: 34,
                    textAlign: 'right',
                  }}
                >
                  {storedButtonSize} px
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSizeOpen(false);
                    openSettings('toolbars');
                  }}
                  style={{ ...customizePillBtn, padding: '2px 6px', fontSize: 11 }}
                >
                  {t('chrB.tb.moreEllipsis')}
                </button>
              </div>
            ) : null}
          </div>
        </ToolHudShell>
      ) : null}

      {/* Floating ghost while dragging an item in Customize Mode */}
      {itemDrag ? (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: itemDrag.x + 12,
            top: itemDrag.y + 12,
            zIndex: surfaceZ + 1,
            pointerEvents: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 9px',
            borderRadius: 8,
            background: cssVar('surface'),
            border: `1px solid ${cssVar('accent-border')}`,
            boxShadow: '0 8px 20px rgba(0,0,0,0.35)',
            color: cssVar('text'),
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          {itemDrag.source.kind !== 'catalog-divider' ? (
            <span style={{ display: 'inline-flex', color: itemDrag.source.color ?? cssVar('text') }}>
              {itemDrag.source.icon}
            </span>
          ) : null}
          <span>{itemDrag.source.label}</span>
          <span
            style={{
              fontSize: 10.5,
              fontWeight: itemDrag.dropReady ? 600 : 400,
              color: itemDrag.dropReady ? cssVar('accent') : cssVar('text-muted'),
            }}
          >
            {itemDrag.dropReady
              ? itemDrag.dropTarget
                ? t('chrB.drag.releaseToPlace')
                : t('chrB.drag.releaseToCreateToolbar')
              : t('chrB.drag.hold')}
          </span>
        </div>
      ) : null}

      {/* Right-click context menu */}
      {contextMenu ? (() => {
        const sizeBar = contextMenu.toolbarSizeId
          ? toolbars.find((b) => b.id === contextMenu.toolbarSizeId)
          : undefined;
        const sizeBarVal = sizeBar ? sizeBar.buttonSize ?? buttonSize : buttonSize;
        return (
          <div
            ref={contextMenuRef}
            role="menu"
            aria-label={t('chrB.tb.aria.options')}
            onPointerDownCapture={raiseToolbar}
            style={{
              ...menuPanelStyle,
              position: 'fixed',
              left: contextMenu.x,
              top: contextMenu.y,
              minWidth: 210,
              zIndex: surfaceZ,
            }}
          >
            {sizeBar ? (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 8px 6px',
                  borderBottom: `1px solid ${cssVar('divider')}`,
                  marginBottom: 2,
                }}
              >
                <span style={{ fontSize: 11, fontWeight: 600, color: cssVar('text-muted') }}>{t('chrB.tb.size')}</span>
                <input
                  type="range"
                  aria-label={t('chrB.tb.aria.thisButtonSize')}
                  min={MIN_TOOLBAR_BUTTON_SIZE}
                  max={MAX_TOOLBAR_BUTTON_SIZE}
                  step={1}
                  value={sizeBarVal}
                  onChange={(e) => setToolbarButtonSize(sizeBar.id, Number(e.target.value))}
                  style={{ flex: 1, minWidth: 78, accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: cssVar('text'),
                    fontVariantNumeric: 'tabular-nums',
                    minWidth: 26,
                    textAlign: 'right',
                  }}
                >
                  {sizeBarVal}
                </span>
                {sizeBar.buttonSize !== undefined ? (
                  <button
                    type="button"
                    title={t('toolbar.tip.followGlobalSize')}
                    onClick={() => setToolbarButtonSize(sizeBar.id, null)}
                    style={{
                      padding: '2px 5px',
                      borderRadius: 5,
                      border: `1px solid ${cssVar('border')}`,
                      background: cssVar('section-bg'),
                      color: cssVar('text-muted'),
                      fontSize: 10,
                      cursor: 'pointer',
                    }}
                  >
                    {t('common.auto')}
                  </button>
                ) : null}
              </div>
            ) : null}
            {contextMenu.items.map((item, idx) => (
              <MenuItem
                key={idx}
                compact={false}
                onClick={() => {
                  setContextMenu(null);
                  item.onClick();
                }}
                style={item.danger ? { color: cssVar('danger') } : undefined}
              >
                {item.icon}
                <span>{item.label}</span>
              </MenuItem>
            ))}
          </div>
        );
      })() : null}
    </>
  );
}

const finishBtn: CSSProperties = {
  height: 38,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent-border')}`,
  background: 'transparent',
  color: cssVar('accent'),
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const removeBadgeStyle: CSSProperties = {
  position: 'absolute',
  top: -5,
  right: -5,
  width: 15,
  height: 15,
  padding: 0,
  borderRadius: '50%',
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface'),
  color: cssVar('text'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  zIndex: 4,
};

const customizePillBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 26,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontSize: 11.5,
  cursor: 'pointer',
};

function mutedCategoryColor(color: string): string {
  return `color-mix(in srgb, ${color} 45%, ${cssVar('text-faint')})`;
}

function Caret() {
  return (
    <svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true">
      <path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function menuItemBtn(active: boolean, disabled: boolean, hovered = false): CSSProperties {
  return menuItemStyle({ active, disabled, hovered, compact: false });
}

function FileIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.5 2.5h5.8l3.2 3.2v7.8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M9.2 2.5v3.3h3.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}
