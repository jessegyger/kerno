import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  Check,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FolderUp,
  GripVertical,
  Lock,
  PackagePlus,
  PanelTop,
  Pin,
  Puzzle,
  RotateCcw,
  Ruler,
  Save,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useAssetStore } from '../session/assetStore';
import { useDesignStore } from '../session/designStore';
import { exportGcadFile, newGcadDocument } from '../core/io/fileActions';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { usePluginStore } from '../plugins/registry';
import { sketchSections, type SketchToolDef } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useToolCoordinator } from '../session/toolCoordinator';
import { usePrintStore } from '../print/printStore';
import { usePrintProfileStore } from '../session/printProfileStore';
import { useVariablesWindow } from './variablesStore';
import { usePluginsWindow } from './pluginsWindowStore';
import {
  ConstraintsMark,
  ConstructionMark,
  FxMark,
  PrimitivesMark,
  SketchMark,
  SolidMark,
  ToolsMark,
} from './marks';
import { AssetsIcon, FusionLibraryIcon, PrintIcon, PrintProfilesIcon } from './menuChromeIcons';
import { MenuItem, menuDividerStyle, menuItemStyle, menuPanelStyle } from './Menu';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import {
  avoidDesignBarTopOverlap,
  computeFloatingRibbonClearance,
  TIMELINE_HEIGHT_PX,
  publishDockedRibbonBottom,
  publishToolbarBottom,
  publishTopRightToolbarBottom,
  useChromeInsets,
  useDesignBarBounds,
} from './chromeLayout';
import { MAX_TOOLBAR_BUTTON_SIZE, MIN_TOOLBAR_BUTTON_SIZE, useToolbarStore } from './toolbarStore';
import {
  DEFAULT_HIDDEN_RIBBON_GROUPS,
  FUSION_RIBBON_LAYOUT_EVENT,
  loadHiddenGroups,
  loadInlineOrder,
  loadPinnedOverrides,
  loadRibbonPos,
  loadTopbarDropdownOrder,
  loadTopbarDropdownPos,
  RIBBON_POS_KEY,
  saveHiddenGroups,
  saveInlineOrder,
  savePinnedOverrides,
  saveRibbonPos,
  saveTopbarDropdownOrder,
  saveTopbarDropdownPos,
  type InlineRibbonItem,
  type RibbonPos,
  type RibbonTab,
} from './fusionRibbonLayout';
import { useTouchKeysStore } from './touchKeysStore';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from './windowFocus';
import { tTool, useI18nStore, useT } from '../i18n';

export { loadRibbonPos, RIBBON_POS_KEY };

export interface RibbonGroupDef {
  id: string;
  title: string;
  color: string;
  pinned: SketchToolDef[];
  all: SketchToolDef[];
}

export function buildFusionRibbonGroups(
  t: (key: Parameters<ReturnType<typeof useT>>[0]) => string,
  pinnedOverrides: Record<string, string[]> = {},
) {
  const sections = sketchSections();
  const sketchTools = sections
    .filter((s) => s.section === 'Draw' || s.section === 'Sketch')
    .flatMap((s) => s.tools);
  const constraintTools = sections.find((s) => s.section === 'Constraints')?.tools ?? [];
  const solidTools = sections.find((s) => s.section === 'Solid')?.tools ?? [];
  const primitiveTools = sections.find((s) => s.section === 'Primitives')?.tools ?? [];
  const rawConstruct = sections.find((s) => s.section === 'Construction')?.tools ?? [];
  const pluginTools = sections.find((s) => s.section === 'Plugins')?.tools ?? [];

  const constructPlanes = rawConstruct.filter((tool) => !INSPECT_IDS.has(tool.id));
  const inspectTools = rawConstruct.filter((tool) => INSPECT_IDS.has(tool.id));

  const allPool = [...sketchTools, ...constraintTools, ...solidTools, ...primitiveTools, ...rawConstruct, ...pluginTools];
  const byId = new Map(allPool.map((tool) => [tool.id, tool]));
  const colorById = new Map<string, string>();
  for (const tool of sketchTools) colorById.set(tool.id, cssVar('palette-sketch'));
  for (const tool of constraintTools) colorById.set(tool.id, cssVar('palette-constraints'));
  for (const tool of solidTools) colorById.set(tool.id, cssVar('palette-solid'));
  for (const tool of primitiveTools) colorById.set(tool.id, cssVar('palette-primitives'));
  for (const tool of constructPlanes) colorById.set(tool.id, cssVar('palette-construction'));
  for (const tool of inspectTools) colorById.set(tool.id, cssVar('palette-analysis'));
  for (const tool of pluginTools) colorById.set(tool.id, tool.customColor ?? cssVar('palette-plugins'));

  const solidCreateAll = solidTools.filter((tool) => SOLID_CREATE_ALL.has(tool.id));
  const solidModifyAll = solidTools.filter((tool) => !SOLID_CREATE_ALL.has(tool.id));
  const solidCreateDefault = pickByOrder(solidTools, SOLID_CREATE_PRIMARY);
  const solidModifyDefault = pickByOrder(solidTools, SOLID_MODIFY_PRIMARY);

  const sketchAndDimPool = [...sketchTools, ...constraintTools];
  const sketchCreateAll = [
    ...sketchTools.filter((tool) => SKETCH_CREATE_ALL.has(tool.id) || !SKETCH_MODIFY_ALL.has(tool.id)),
    ...constraintTools.filter((tool) => tool.id.startsWith('dimension.')),
  ];
  const sketchModifyAll = sketchTools.filter((tool) => SKETCH_MODIFY_ALL.has(tool.id));
  const sketchCreateDefault = pickByOrder(sketchAndDimPool, SKETCH_CREATE_PRIMARY);
  const sketchModifyDefault = pickByOrder(sketchTools, SKETCH_MODIFY_PRIMARY);
  const constraintDefault = pickByOrder(constraintTools, CONSTRAINT_PRIMARY);
  if (constraintDefault.length === 0 && constraintTools.length > 0) {
    constraintDefault.push(...constraintTools.slice(0, 4));
  }

  const resolvePinned = (groupId: string, fallback: SketchToolDef[]): SketchToolDef[] => {
    const override = pinnedOverrides[groupId];
    if (!override) return fallback;
    return pickByOrder(allPool, override);
  };

  const firstSketchTool = sketchTools.find((tool) => tool.id === 'line') ?? sketchTools[0] ?? null;

  const solid: RibbonGroupDef[] = [
    ...(firstSketchTool
      ? [
          {
            id: 'solid-sketch',
            title: t('ribbon.group.sketch'),
            color: cssVar('palette-sketch'),
            pinned: resolvePinned('solid-sketch', [firstSketchTool]),
            all: sketchTools,
          },
        ]
      : []),
    {
      id: 'solid-create',
      title: t('ribbon.group.create'),
      color: cssVar('palette-solid'),
      pinned: resolvePinned('solid-create', solidCreateDefault.length > 0 ? solidCreateDefault : solidCreateAll.slice(0, 4)),
      all: solidCreateAll,
    },
    ...(primitiveTools.length > 0
      ? [
          {
            id: 'solid-primitives',
            title: t('ribbon.group.shapes'),
            color: cssVar('palette-primitives'),
            pinned: resolvePinned('solid-primitives', primitiveTools.slice(0, 2)),
            all: primitiveTools,
          },
        ]
      : []),
    {
      id: 'solid-modify',
      title: t('ribbon.group.modify'),
      color: cssVar('palette-solid'),
      pinned: resolvePinned('solid-modify', solidModifyDefault.length > 0 ? solidModifyDefault : solidModifyAll.slice(0, 4)),
      all: solidModifyAll,
    },
    ...(constructPlanes.length > 0
      ? [
          {
            id: 'solid-construct',
            title: t('ribbon.group.construct'),
            color: cssVar('palette-construction'),
            pinned: resolvePinned('solid-construct', constructPlanes.slice(0, 1)),
            all: constructPlanes,
          },
        ]
      : []),
    ...(inspectTools.length > 0
      ? [
          {
            id: 'solid-inspect',
            title: t('ribbon.group.inspect'),
            color: cssVar('palette-analysis'),
            pinned: resolvePinned('solid-inspect', inspectTools.slice(0, 1)),
            all: inspectTools,
          },
        ]
      : []),
    ...(pluginTools.length > 0
      ? [
          {
            id: 'solid-plugins',
            title: 'PLUGINS',
            color: cssVar('palette-plugins'),
            pinned: resolvePinned('solid-plugins', pluginTools.slice(0, 2)),
            all: pluginTools,
          },
        ]
      : []),
  ];

  const sketch: RibbonGroupDef[] = [
    {
      id: 'sketch-create',
      title: t('ribbon.group.create'),
      color: cssVar('palette-sketch'),
      pinned: resolvePinned('sketch-create', sketchCreateDefault.length > 0 ? sketchCreateDefault : sketchCreateAll.slice(0, 5)),
      all: sketchCreateAll,
    },
    {
      id: 'sketch-modify',
      title: t('ribbon.group.modify'),
      color: cssVar('palette-sketch'),
      pinned: resolvePinned('sketch-modify', sketchModifyDefault.length > 0 ? sketchModifyDefault : sketchModifyAll.slice(0, 3)),
      all: sketchModifyAll,
    },
    {
      id: 'sketch-constraints',
      title: t('ribbon.group.constraints'),
      color: cssVar('palette-constraints'),
      pinned: resolvePinned('sketch-constraints', constraintDefault),
      all: constraintTools,
    },
    ...(inspectTools.length > 0
      ? [
          {
            id: 'sketch-inspect',
            title: t('ribbon.group.inspect'),
            color: cssVar('palette-analysis'),
            pinned: resolvePinned('sketch-inspect', inspectTools.slice(0, 1)),
            all: inspectTools,
          },
        ]
      : []),
  ];

  return {
    solidGroups: solid,
    sketchGroups: sketch,
    pluginTools,
    allToolsById: byId,
    toolColorById: colorById,
  };
}

interface OpenDropdownState {
  groupId: string;
  anchor: { left: number; top: number; bottom: number };
}

interface ContextMenuState {
  x: number;
  y: number;
  items: { label: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onClick: () => void }[];
}

type RibbonDragSource =
  | { kind: 'pinned'; groupId: string; index: number; tool: SketchToolDef; color: string }
  | { kind: 'catalog'; groupId: string; tool: SketchToolDef; color: string }
  | {
      kind: 'inline';
      tab: RibbonTab;
      index: number;
      item: InlineRibbonItem;
      label: string;
      icon: ReactNode;
      color: string;
      tool?: SketchToolDef;
    }
  | {
      kind: 'topbar-dd';
      tab: RibbonTab;
      index: number;
      groupId: string;
      label: string;
      icon: ReactNode;
      color: string;
    };

interface RibbonItemDrag {
  source: RibbonDragSource;
  x: number;
  y: number;
  dropTarget: { groupId: string; index: number } | null;
  dropReady: boolean;
}

const SOLID_CREATE_PRIMARY = ['extrude', 'revolve', 'sweep', 'loft', 'hole'];
const SOLID_CREATE_ALL = new Set(['extrude', 'revolve', 'sweep', 'loft', 'pipe', 'coil', 'hole', 'thread', 'mirror', 'mirror3d', 'patternRect3d', 'patternCirc3d', 'patternPath3d', 'text', 'solidText']);
const SOLID_MODIFY_PRIMARY = ['pushPull', 'fillet', 'chamfer3d', 'shell', 'combine'];

const SKETCH_CREATE_PRIMARY = ['line', 'rectangle', 'circle', 'arc', 'mirror', 'dimension.distance'];
const SKETCH_CREATE_ALL = new Set(['line', 'rectangle', 'circle', 'arc', 'spline', 'polygon', 'ellipse', 'point', 'text', 'mirror']);
const SKETCH_MODIFY_PRIMARY = ['sketchFillet', 'trim', 'offset'];
const SKETCH_MODIFY_ALL = new Set(['sketchFillet', 'chamfer', 'trim', 'extend', 'offset', 'mirror', 'sketchMove', 'patternRect', 'patternCirc', 'patternPath']);

const CONSTRAINT_PRIMARY = [
  'constraint.coincident',
  'constraint.horizontal',
  'constraint.vertical',
  'constraint.tangent',
];

const INSPECT_IDS = new Set(['measure', 'sectionAnalysis', 'overhangAnalysis', 'printOrientation', 'comparator', 'physics']);

function shortLabel(label: string): string {
  const map: Record<string, string> = {
    'Section Analysis': 'Section',
    'Overhang Analysis': 'Overhangs',
    'Construction Plane': 'Plane',
    'Offset Plane': 'Offset',
    'Plane at Angle': 'Angle',
    'Midplane': 'Midplane',
    'Plane Along Path': 'Along Path',
    'Plane Through Two Edges': '2 Edges',
    'Plane Through Three Points': '3 Points',
    'Tangent Plane': 'Tangent',
    'Rectangle': 'Rect',
    'Split Body': 'Split',
    'Rectangular Pattern': 'Rect Pat',
    'Circular Pattern': 'Circ Pat',
    'Sketch Move': 'Move',
    'Horizontal / Vertical': 'Horiz/Vert',
    'Distance': 'Dimension',
    'Coincident': 'Coincide',
    'Horizontal': 'Horiz',
    'Vertical': 'Vert',
    'Perpendicular': 'Perp',
  };
  return map[label] ?? label;
}

function titleCaseGroup(title: string): string {
  return title.charAt(0).toUpperCase() + title.slice(1).toLowerCase();
}

function categoryDropdownIcon(groupId: string, size = 18): ReactNode {
  switch (groupId) {
    case 'solid-sketch':
    case 'sketch-create':
      return <SketchMark size={size} />;
    case 'solid-create':
      return <SolidMark size={size} />;
    case 'solid-primitives':
      return <PrimitivesMark size={size} />;
    case 'solid-modify':
    case 'sketch-modify':
      return <ToolsMark size={size} />;
    case 'solid-construct':
      return <ConstructionMark size={size} />;
    case 'solid-inspect':
    case 'sketch-inspect':
      return <Ruler size={size} />;
    case 'solid-plugins':
      return <Puzzle size={size} />;
    case 'sketch-constraints':
      return <ConstraintsMark size={size} />;
    default:
      return <SolidMark size={size} />;
  }
}

function pickByOrder(pool: SketchToolDef[], ids: string[]): SketchToolDef[] {
  const byId = new Map(pool.map((t) => [t.id, t]));
  const picked: SketchToolDef[] = [];
  for (const id of ids) {
    const found = byId.get(id);
    if (found) picked.push(found);
  }
  return picked;
}

/**
 * Fusion 360-style labeled ribbon workflow preset.
 * Sits right at the top, draggable from any open header space, resizable on left/right edges,
 * with clickable group dropdowns and press-and-drag customization (reorganize, add, remove).
 */
export function FusionRibbon() {
  const t = useT();
  const locale = useI18nStore((s) => s.locale);
  const localeBundleVersion = useI18nStore((s) => s.bundleVersion);
  const pluginRecords = usePluginStore((s) => s.records);
  const buttonSize = useToolbarStore((s) => s.buttonSize);
  const setButtonSize = useToolbarStore((s) => s.setButtonSize);
  const ribbonStyle = useToolbarStore((s) => s.fusionRibbonStyle);
  const setRibbonStyle = useToolbarStore((s) => s.setFusionRibbonStyle);
  const resetRibbonStyle = useToolbarStore((s) => s.resetFusionRibbonStyle);
  const chrome = useChromeInsets();
  const openSettings = useSettingsStore((s) => s.openSettings);
  const mode = useSketchStore((s) => s.mode);
  const drawTool = useSketchStore((s) => s.tool);
  const constraintTool = useSketchStore((s) => s.constraintTool);
  const finishSketch = useSketchStore((s) => s.finishSketch);
  const inSketch = mode === 'sketch' || mode === 'draw';
  const drawing = mode === 'draw' || mode === 'pick-plane' || mode === 'pick-sketch';
  const activeToolId = useToolCoordinator((s) => s.activeToolId);
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const drawerWidth = useDesignStore((s) => s.drawerWidth);
  const drawerBump = !chrome.phone && drawerOpen ? drawerWidth : 0;

  const [tab, setTab] = useState<RibbonTab>(() => (inSketch ? 'sketch' : 'solid'));
  const [openDropdown, setOpenDropdown] = useState<OpenDropdownState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [stylePopover, setStylePopover] = useState<{ x: number; y: number } | null>(null);

  // The ribbon shares the toolbar's focus surface: clicking it lifts the ribbon and its
  // open dropdown above any floating window.
  const surfaceId = 'toolbar:fusion';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const raiseRibbon = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId]);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [hoveredPluginBadgeId, setHoveredPluginBadgeId] = useState<string | null>(null);
  const [pos, setPos] = useState<RibbonPos>(() => loadRibbonPos());
  const [pinnedOverrides, setPinnedOverrides] = useState<Record<string, string[]>>(() => loadPinnedOverrides());
  const [inlineOrder, setInlineOrder] = useState<Partial<Record<RibbonTab, InlineRibbonItem[]>>>(() => loadInlineOrder());
  const [topbarOrder, setTopbarOrder] = useState<Partial<Record<RibbonTab, string[]>>>(() => loadTopbarDropdownOrder());
  const [topbarPos, setTopbarPos] = useState<Record<string, number>>(() => loadTopbarDropdownPos());
  const [hiddenGroups, setHiddenGroups] = useState<string[]>(() => loadHiddenGroups());
  const [autoTopbarFrac, setAutoTopbarFrac] = useState<Record<string, number>>({});
  const [dragCoords, setDragCoords] = useState<{ left: number; top: number } | null>(null);
  const [resizeState, setResizeState] = useState<{ left: number; width: number } | null>(null);
  const [dividerDrag, setDividerDrag] = useState<{ groupId: string; slackPx: number } | null>(null);
  const [hoveredDividerGroupId, setHoveredDividerGroupId] = useState<string | null>(null);
  const [itemDrag, setItemDrag] = useState<RibbonItemDrag | null>(null);
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [ribbonSize, setRibbonSize] = useState({ width: 720, height: 82 });

  const wrapRef = useRef<HTMLDivElement>(null);
  const toolsRowRef = useRef<HTMLDivElement>(null);
  const topbarTrackRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [overflowTrim, setOverflowTrim] = useState(0);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const stylePopoverRef = useRef<HTMLDivElement>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const suppressContextUntilRef = useRef<number>(0);
  const isBarDraggingRef = useRef<boolean>(false);
  const isItemDraggingRef = useRef<boolean>(false);
  const prevInSketchRef = useRef(inSketch);

  useEffect(() => {
    const onResize = () => setViewport({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const reloadFromStorage = () => {
      setPos(loadRibbonPos());
      setPinnedOverrides(loadPinnedOverrides());
      setInlineOrder(loadInlineOrder());
      setTopbarOrder(loadTopbarDropdownOrder());
      setTopbarPos(loadTopbarDropdownPos());
      setHiddenGroups(loadHiddenGroups());
    };
    window.addEventListener(FUSION_RIBBON_LAYOUT_EVENT, reloadFromStorage);
    return () => window.removeEventListener(FUSION_RIBBON_LAYOUT_EVENT, reloadFromStorage);
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setRibbonSize((prev) =>
          prev.width === Math.round(r.width) && prev.height === Math.round(r.height)
            ? prev
            : { width: Math.round(r.width), height: Math.round(r.height) },
        );
      }
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [tab, inSketch, buttonSize, pinnedOverrides, pos.width, resizeState]);

  useEffect(() => {
    if (inSketch && !prevInSketchRef.current) setTab('sketch');
    else if (!inSketch && prevInSketchRef.current) setTab('solid');
    prevInSketchRef.current = inSketch;
  }, [inSketch]);

  useEffect(() => {
    if (!openDropdown && !contextMenu && !stylePopover) return;
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (contextMenu && !contextMenuRef.current?.contains(target)) setContextMenu(null);
      if (stylePopover && !stylePopoverRef.current?.contains(target)) setStylePopover(null);
      if (openDropdown && !wrapRef.current?.contains(target) && !dropdownRef.current?.contains(target)) {
        setOpenDropdown(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (stylePopover) setStylePopover(null);
        else if (contextMenu) setContextMenu(null);
        else setOpenDropdown(null);
      }
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [openDropdown, contextMenu, stylePopover]);

  const isDockedTop = pos.dockedTop === true && !dragCoords;
  const isLocked = pos.locked === true;

  const { solidGroups, sketchGroups, pluginTools, allToolsById, toolColorById } = useMemo(
    () => buildFusionRibbonGroups(t, pinnedOverrides),
    [pinnedOverrides, locale, localeBundleVersion, pluginRecords],
  );

  const hiddenGroupsSet = useMemo(() => new Set(hiddenGroups), [hiddenGroups]);
  const allTabGroups = tab === 'sketch' ? sketchGroups : solidGroups;
  const currentGroups = useMemo(() => {
    const visible = allTabGroups.filter((g) => !hiddenGroupsSet.has(g.id));
    return visible.length > 0 ? visible : allTabGroups.slice(0, 1);
  }, [allTabGroups, hiddenGroupsSet]);

  const toggleGroupHidden = (groupId: string) => {
    if (isLocked) return;
    setHiddenGroups((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(groupId)) {
        nextSet.delete(groupId);
      } else {
        // Never allow hiding the last visible category on the active tab
        const remainingVisible = allTabGroups.filter((g) => g.id !== groupId && !nextSet.has(g.id));
        if (remainingVisible.length === 0) return prev;
        nextSet.add(groupId);
      }
      const next = [...nextSet];
      saveHiddenGroups(next);
      return next;
    });
    if (openDropdown?.groupId === groupId) setOpenDropdown(null);
  };

  const groupsById = useMemo(
    () => new Map([...solidGroups, ...sketchGroups].map((g) => [g.id, g])),
    [solidGroups, sketchGroups],
  );

  const inlineItems: InlineRibbonItem[] = useMemo(() => {
    const validGroupIds = new Set(currentGroups.map((g) => g.id));
    const saved = inlineOrder[tab];
    if (!saved || saved.length === 0) {
      const defaults: InlineRibbonItem[] = [];
      for (const g of currentGroups) {
        defaults.push({ kind: 'dropdown', groupId: g.id });
        for (const t of g.pinned) {
          defaults.push({ kind: 'tool', toolId: t.id, groupId: g.id });
        }
      }
      return defaults;
    }
    const result: InlineRibbonItem[] = [];
    const seenDropdowns = new Set<string>();
    const seenTools = new Set<string>();
    for (const item of saved) {
      if (item.kind === 'dropdown') {
        if (validGroupIds.has(item.groupId) && !seenDropdowns.has(item.groupId)) {
          seenDropdowns.add(item.groupId);
          result.push(item);
        }
      } else if (allToolsById.has(item.toolId) && !seenTools.has(item.toolId)) {
        seenTools.add(item.toolId);
        result.push(item);
      }
    }
    for (const g of currentGroups) {
      if (!seenDropdowns.has(g.id)) {
        result.push({ kind: 'dropdown', groupId: g.id });
      }
    }
    return result;
  }, [inlineOrder, tab, currentGroups, allToolsById]);

  const updateInlineTabItems = (
    targetTab: RibbonTab,
    updater: (list: InlineRibbonItem[]) => InlineRibbonItem[],
  ) => {
    if (isLocked) return;
    setInlineOrder((prev) => {
      const base = prev[targetTab] && prev[targetTab]!.length > 0 ? [...prev[targetTab]!] : [...inlineItems];
      const nextList = updater(base);
      const next = { ...prev, [targetTab]: nextList };
      saveInlineOrder(next);
      return next;
    });
  };

  const moveInlineItem = (targetTab: RibbonTab, fromIndex: number, toIndex: number) => {
    updateInlineTabItems(targetTab, (list) => {
      if (fromIndex < 0 || fromIndex >= list.length) return list;
      const [moved] = list.splice(fromIndex, 1);
      const adj = toIndex > fromIndex ? toIndex - 1 : toIndex;
      const clamped = Math.max(0, Math.min(list.length, adj));
      list.splice(clamped, 0, moved);
      return list;
    });
  };

  const insertInlineTool = (targetTab: RibbonTab, toolId: string, groupId: string, toIndex?: number) => {
    updateInlineTabItems(targetTab, (list) => {
      const filtered = list.filter((it) => !(it.kind === 'tool' && it.toolId === toolId));
      const at = toIndex === undefined ? filtered.length : Math.max(0, Math.min(filtered.length, toIndex));
      filtered.splice(at, 0, { kind: 'tool', toolId, groupId });
      return filtered;
    });
  };

  const removeInlineToolAt = (targetTab: RibbonTab, index: number) => {
    updateInlineTabItems(targetTab, (list) => {
      if (index < 0 || index >= list.length) return list;
      if (list[index]?.kind !== 'tool') return list;
      list.splice(index, 1);
      return list;
    });
  };

  const removeInlineToolById = (targetTab: RibbonTab, toolId: string) => {
    updateInlineTabItems(targetTab, (list) => list.filter((it) => !(it.kind === 'tool' && it.toolId === toolId)));
  };

  const topbarDropdownGroups: RibbonGroupDef[] = useMemo(() => {
    const saved = topbarOrder[tab];
    if (!saved || saved.length === 0) return currentGroups;
    const byId = new Map(currentGroups.map((g) => [g.id, g]));
    const ordered: RibbonGroupDef[] = [];
    const seen = new Set<string>();
    for (const id of saved) {
      const g = byId.get(id);
      if (g && !seen.has(id)) {
        seen.add(id);
        ordered.push(g);
      }
    }
    for (const g of currentGroups) {
      if (!seen.has(g.id)) ordered.push(g);
    }
    return ordered;
  }, [topbarOrder, tab, currentGroups]);

  const moveTopbarDropdown = (targetTab: RibbonTab, fromIndex: number, toIndex: number) => {
    if (isLocked) return;
    setTopbarOrder((prev) => {
      const base =
        prev[targetTab] && prev[targetTab]!.length > 0
          ? [...prev[targetTab]!]
          : topbarDropdownGroups.map((g) => g.id);
      if (fromIndex < 0 || fromIndex >= base.length) return prev;
      const [moved] = base.splice(fromIndex, 1);
      const adj = toIndex > fromIndex ? toIndex - 1 : toIndex;
      const clamped = Math.max(0, Math.min(base.length, adj));
      base.splice(clamped, 0, moved);
      const next = { ...prev, [targetTab]: base };
      saveTopbarDropdownOrder(next);
      return next;
    });
  };

  const updateGroupPins = (updater: (current: Record<string, string[]>) => Record<string, string[]>) => {
    setPinnedOverrides((prev) => {
      // Seed any group we're about to mutate from its current visible pinned list
      const base: Record<string, string[]> = { ...prev };
      for (const g of [...solidGroups, ...sketchGroups]) {
        if (!base[g.id]) base[g.id] = g.pinned.map((t) => t.id);
      }
      const next = updater(base);
      savePinnedOverrides(next);
      return next;
    });
  };

  const pinToolInGroup = (groupId: string, toolId: string, index?: number) => {
    if (isLocked) return;
    updateGroupPins((map) => {
      const list = [...(map[groupId] ?? [])].filter((id) => id !== toolId);
      const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, index));
      list.splice(at, 0, toolId);
      return { ...map, [groupId]: list };
    });
  };

  const unpinToolInGroup = (groupId: string, toolId: string) => {
    if (isLocked) return;
    updateGroupPins((map) => ({
      ...map,
      [groupId]: (map[groupId] ?? []).filter((id) => id !== toolId),
    }));
  };

  const moveToolAcrossGroups = (fromGroupId: string, fromIndex: number, toGroupId: string, toIndex: number) => {
    if (isLocked) return;
    updateGroupPins((map) => {
      const src = [...(map[fromGroupId] ?? [])];
      if (fromIndex < 0 || fromIndex >= src.length) return map;
      const [moved] = src.splice(fromIndex, 1);
      if (fromGroupId === toGroupId) {
        const adj = toIndex > fromIndex ? toIndex - 1 : toIndex;
        const clamped = Math.max(0, Math.min(src.length, adj));
        src.splice(clamped, 0, moved);
        return { ...map, [fromGroupId]: src };
      }
      const dst = [...(map[toGroupId] ?? [])].filter((id) => id !== moved);
      const clamped = Math.max(0, Math.min(dst.length, toIndex));
      dst.splice(clamped, 0, moved);
      return { ...map, [fromGroupId]: src, [toGroupId]: dst };
    });
  };

  const toggleLocked = () => {
    const updated: RibbonPos = { ...pos, locked: !isLocked };
    setPos(updated);
    saveRibbonPos(updated);
    setContextMenu(null);
  };

  const resetRibbon = () => {
    if (isLocked) return;
    setPinnedOverrides({});
    savePinnedOverrides({});
    setInlineOrder({});
    saveInlineOrder({});
    setTopbarOrder({});
    saveTopbarDropdownOrder({});
    setTopbarPos({});
    saveTopbarDropdownPos({});
    const defHidden = [...DEFAULT_HIDDEN_RIBBON_GROUPS];
    setHiddenGroups(defHidden);
    saveHiddenGroups(defHidden);
    const resetPos: RibbonPos = { dock: 'top', x: 0, y: 0, centered: true, width: null, dockedTop: false, locked: false };
    setPos(resetPos);
    saveRibbonPos(resetPos);
    setContextMenu(null);
  };

  const toggleDockedTop = () => {
    if (isLocked) return;
    const nextDocked = !pos.dockedTop;
    const updated: RibbonPos = nextDocked
      ? { ...pos, dock: 'top', centered: true, dockedTop: true }
      : { ...pos, dock: 'top', x: 0, y: 0, centered: true, dockedTop: false };
    setPos(updated);
    saveRibbonPos(updated);
    setContextMenu(null);
  };

  const openStylePopoverAt = (anchorX?: number) => {
    const popW = 252;
    const popH = 260;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rect = wrapRef.current?.getBoundingClientRect();
    const px = Math.min(vw - popW - 10, Math.max(10, (anchorX ?? (rect ? rect.left + 12 : left)) - popW / 2));
    const belowY = (rect ? rect.bottom : top + ribbonSize.height) + 10;
    const aboveY = (rect ? rect.top : top) - popH - 10;
    const py = belowY + popH <= vh - 10 ? belowY : Math.max(10, aboveY);
    setStylePopover({ x: Math.round(px), y: Math.round(py) });
  };

  const beginStylePopoverDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if ((event.target as HTMLElement).closest('button')) return;
    if (!stylePopover) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = stylePopover.x;
    const originY = stylePopover.y;
    const popW = stylePopoverRef.current?.offsetWidth ?? 252;
    const popH = stylePopoverRef.current?.offsetHeight ?? 260;
    const onMove = (ev: PointerEvent) => {
      const nx = Math.min(window.innerWidth - popW - 8, Math.max(8, originX + (ev.clientX - startX)));
      const ny = Math.min(window.innerHeight - popH - 8, Math.max(8, originY + (ev.clientY - startY)));
      setStylePopover({ x: Math.round(nx), y: Math.round(ny) });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const buildToolbarContextMenuItems = (at?: { x: number; y: number }): ContextMenuState['items'] => [
    {
      label: isLocked ? t('chrB.ribbon.unlockToolbar') : t('chrB.ribbon.lockToolbar'),
      icon: isLocked ? <Unlock size={14} /> : <Lock size={14} />,
      onClick: toggleLocked,
    },
    {
      label: t('chrB.ribbon.appearanceEllipsis'),
      icon: <SlidersHorizontal size={14} />,
      onClick: () => openStylePopoverAt(at?.x),
    },
    {
      label: pos.dockedTop ? t('chrB.ribbon.undockFloating') : t('chrB.ribbon.dockFullWidth'),
      icon: <PanelTop size={14} />,
      disabled: isLocked,
      onClick: toggleDockedTop,
    },
    {
      label: t('chrB.ribbon.resetLayoutTools'),
      icon: <RotateCcw size={14} />,
      disabled: isLocked,
      onClick: resetRibbon,
    },
  ];

  const beginDividerDrag = (group: RibbonGroupDef, event: ReactPointerEvent<HTMLDivElement>) => {
    if (isLocked || event.button !== 0 || chrome.phone) return;
    event.preventDefault();
    event.stopPropagation();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    setOpenDropdown(null);
    setContextMenu(null);
    setDividerDrag({ groupId: group.id, slackPx: 0 });
    suppressContextUntilRef.current = performance.now() + 800;

    // If the floating ribbon had a fixed manual width, snapshot every group's currently
    // visible tools first so clearing `pos.width` never changes neighboring sections.
    if (pos.width !== null && !pos.dockedTop) {
      const snapshot: Record<string, string[]> = {};
      for (const g of displayGroups) {
        snapshot[g.id] = g.pinned.map((t) => t.id);
      }
      setPinnedOverrides((prev) => {
        const merged = { ...prev, ...snapshot };
        savePinnedOverrides(merged);
        return merged;
      });
      const autoPos: RibbonPos = { ...pos, width: null };
      setPos(autoPos);
      saveRibbonPos(autoPos);
    }

    let anchorX = event.clientX;
    const stepPx = Math.max(36, btnMinW + 3);
    const orderedPool: SketchToolDef[] = [
      ...group.pinned,
      ...group.all.filter((t) => !group.pinned.some((p) => p.id === t.id)),
    ];
    const startCount = group.pinned.length;
    let currentCount = startCount;
    let latestIds = group.pinned.map((t) => t.id);

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      let dx = ev.clientX - anchorX;
      let changed = false;
      while (dx >= stepPx * 0.5 && currentCount < orderedPool.length) {
        currentCount += 1;
        anchorX += stepPx;
        dx -= stepPx;
        changed = true;
      }
      while (dx <= -stepPx * 0.5 && currentCount > 1) {
        currentCount -= 1;
        anchorX -= stepPx;
        dx += stepPx;
        changed = true;
      }
      if (changed) {
        latestIds = orderedPool.slice(0, currentCount).map((t) => t.id);
        setPinnedOverrides((prev) => ({ ...prev, [group.id]: latestIds }));
      }
      // Smoothly track pointer between tool snaps (clamped so it never overlaps buttons).
      const canGrow = currentCount < orderedPool.length;
      const canShrink = currentCount > 1;
      const clampedSlack = Math.max(canShrink ? -12 : 0, Math.min(canGrow ? stepPx * 0.65 : 0, dx));
      setDividerDrag({ groupId: group.id, slackPx: Math.round(clampedSlack) });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDividerDrag(null);
      suppressContextUntilRef.current = performance.now() + 300;
      if (currentCount !== startCount) {
        setPinnedOverrides((prev) => {
          const next = { ...prev, [group.id]: latestIds };
          savePinnedOverrides(next);
          return next;
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const resetGroupDivider = (groupId: string) => {
    if (isLocked) return;
    setPinnedOverrides((prev) => {
      if (!(groupId in prev)) return prev;
      const next = { ...prev };
      delete next[groupId];
      savePinnedOverrides(next);
      return next;
    });
  };

  // Top sits right at chrome.toolbarTop (12px on desktop — up where it belongs!)
  const scale = chrome.phone ? 0.85 : buttonSize / 38;
  const showToolLabels = !chrome.phone && ribbonStyle.showLabels;
  const itemGap = chrome.phone ? 1 : ribbonStyle.iconSpacing;
  const btnPadX = chrome.phone ? 3 : Math.max(2, Math.min(8, Math.round(2 + itemGap * 0.25)));
  const iconSizePx = Math.max(12, Math.round(18 * scale));
  const btnMinW = chrome.phone ? 30 : Math.max(20, iconSizePx + btnPadX * 2);
  const btnH = chrome.phone
    ? 28
    : Math.round(iconSizePx + (showToolLabels ? ribbonStyle.labelSize * 1.15 + 11 : 8));
  const finishPanelWidth = inSketch && !chrome.phone ? Math.round(160 * scale) : 0;

  const designBarBounds = useDesignBarBounds();
  const topFloor = Math.max(6, chrome.toolbarTop);
  const bottomLimit = Math.max(topFloor + ribbonSize.height, viewport.vh - TIMELINE_HEIGHT_PX - 6);
  const effectiveWidth = chrome.phone || isDockedTop ? null : (resizeState?.width ?? pos.width);
  const outerWidth = chrome.phone
    ? Math.max(200, viewport.vw - 12)
    : effectiveWidth !== null
      ? Math.min(viewport.vw - 12, effectiveWidth + finishPanelWidth)
      : undefined;
  const measuredW = outerWidth ?? ribbonSize.width;
  const minLeft = drawerBump + 6;
  const maxLeft = Math.max(minLeft, viewport.vw - measuredW - 6);
  const maxTop = Math.max(topFloor, bottomLimit - ribbonSize.height);

  // When widened beyond its auto-fit width, progressively pop in more tools from each group's catalog
  const { displayGroups, autoAddedCount } = useMemo(() => {
    if (effectiveWidth === null) return { displayGroups: currentGroups, autoAddedCount: 0 };
    const slotW = btnMinW + itemGap + 2;
    const baseNaturalW =
      currentGroups.reduce((sum, g) => sum + g.pinned.length * slotW + 15, 0) + 6;
    let extraSlots = Math.max(0, Math.floor((effectiveWidth - baseNaturalW) / slotW) - overflowTrim);
    if (extraSlots <= 0) return { displayGroups: currentGroups, autoAddedCount: 0 };

    const lists = currentGroups.map((g) => ({
      ...g,
      pinned: [...g.pinned],
      extras: g.all.filter((t) => !g.pinned.some((p) => p.id === t.id)),
    }));

    let added = 0;
    let progress = true;
    while (extraSlots > 0 && progress) {
      progress = false;
      for (const g of lists) {
        if (extraSlots <= 0) break;
        const next = g.extras.shift();
        if (next) {
          g.pinned.push(next);
          extraSlots -= 1;
          added += 1;
          progress = true;
        }
      }
    }
    return {
      displayGroups: lists.map(({ extras: _extras, ...rest }) => rest),
      autoAddedCount: added,
    };
  }, [currentGroups, effectiveWidth, btnMinW, itemGap, overflowTrim]);

  useLayoutEffect(() => {
    setOverflowTrim(0);
  }, [effectiveWidth, pinnedOverrides, tab, buttonSize]);

  useLayoutEffect(() => {
    const row = toolsRowRef.current;
    if (!row || effectiveWidth === null || autoAddedCount <= 0) return;
    if (row.scrollWidth > row.clientWidth + 1) {
      setOverflowTrim((t) => t + 1);
    }
  }, [displayGroups, effectiveWidth, autoAddedCount]);

  // Auto-align free-movable top-bar dropdowns directly over their section centers until manually dragged
  useLayoutEffect(() => {
    if (ribbonStyle.dropdownPlacement !== 'topbar' || !ribbonStyle.topbarFreeMove) return;
    const track = topbarTrackRef.current;
    const wrap = wrapRef.current;
    if (!track || !wrap) return;
    const trackRect = track.getBoundingClientRect();
    if (trackRect.width <= 20) return;
    const next: Record<string, number> = {};
    const groupNodes = Array.from(wrap.querySelectorAll<HTMLElement>('[data-ribbon-group]'));
    for (const gNode of groupNodes) {
      const id = gNode.dataset.ribbonGroup;
      if (!id) continue;
      const gRect = gNode.getBoundingClientRect();
      const center = gRect.left + gRect.width / 2 - trackRect.left;
      next[id] = Math.max(0.02, Math.min(0.98, center / trackRect.width));
    }
    setAutoTopbarFrac((prev) => {
      const keys = Object.keys(next);
      if (keys.length === Object.keys(prev).length && keys.every((k) => Math.abs((prev[k] ?? -1) - next[k]) < 0.005)) {
        return prev;
      }
      return next;
    });
  }, [
    ribbonStyle.dropdownPlacement,
    ribbonStyle.topbarFreeMove,
    ribbonStyle.topbarShowLabels,
    ribbonStyle.iconSpacing,
    ribbonStyle.showLabels,
    tab,
    buttonSize,
    ribbonSize.width,
    pinnedOverrides,
    isDockedTop,
  ]);

  const beginTopbarFreeDrag = (groupId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (isLocked) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const track = topbarTrackRef.current;
    if (!track) return;
    const trackRect = track.getBoundingClientRect();
    if (trackRect.width <= 20) return;
    const btnEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const btnW = btnEl.offsetWidth || 32;
    const usableW = Math.max(1, trackRect.width - btnW);
    const startFrac = topbarPos[groupId] ?? autoTopbarFrac[groupId] ?? 0.5;
    let started = false;
    let latestFrac = startFrac;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      if (!started && Math.abs(dx) < 4) return;
      if (!started) {
        started = true;
        suppressClickUntilRef.current = performance.now() + 400;
        suppressContextUntilRef.current = performance.now() + 800;
        setOpenDropdown(null);
        setContextMenu(null);
        try {
          btnEl.setPointerCapture(pointerId);
        } catch {
          // ignore
        }
      }
      const nextPx = Math.max(0, Math.min(usableW, startFrac * usableW + dx));
      latestFrac = nextPx / usableW;
      setTopbarPos((prev) => ({ ...prev, [groupId]: latestFrac }));
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      try {
        if (btnEl.hasPointerCapture(pointerId)) btnEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (started) {
        suppressClickUntilRef.current = performance.now() + 300;
        setTopbarPos((prev) => {
          const next = { ...prev, [groupId]: latestFrac };
          saveTopbarDropdownPos(next);
          return next;
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const idealTopLeft =
    pos.centered && pos.dock !== 'float'
      ? Math.round(Math.max(minLeft, drawerBump + (viewport.vw - drawerBump - measuredW) / 2))
      : Math.round(Math.min(maxLeft, Math.max(minLeft, pos.x)));
  const rawTop =
    pos.dock === 'top'
      ? topFloor
      : pos.dock === 'bottom'
        ? maxTop
        : Math.round(Math.min(maxTop, Math.max(topFloor, pos.y)));
  const needsTabAvoid =
    !chrome.phone &&
    designBarBounds &&
    (pos.dock === 'top' ||
      (pos.dock === 'float' && rawTop < designBarBounds.bottom + 4 && idealTopLeft < designBarBounds.right + 6));
  const topPlaced = needsTabAvoid
    ? avoidDesignBarTopOverlap({
        vw: viewport.vw,
        measuredW,
        topFloor: pos.dock === 'top' ? topFloor : rawTop,
        idealLeft: idealTopLeft,
        bounds: designBarBounds,
      })
    : null;

  const usePhoneTopPin = chrome.phone && pos.dock === 'top' && pos.centered && !dragCoords;

  const resolvedLeft = usePhoneTopPin
    ? 6
    : topPlaced
      ? Math.round(Math.min(maxLeft, Math.max(minLeft, topPlaced.left)))
      : idealTopLeft;
  const resolvedTop = usePhoneTopPin
    ? topFloor
    : topPlaced
      ? Math.round(Math.min(maxTop, Math.max(topFloor, topPlaced.top)))
      : rawTop;

  const left = dragCoords ? dragCoords.left : resizeState ? resizeState.left : resolvedLeft;
  const top = dragCoords ? dragCoords.top : resolvedTop;

  // Publish live clearance for Browser, DesignBar, ViewCube, and default right-side Tool HUDs
  // across docked-top, phone, and floating tablet/desktop Fusion Ribbon layouts.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const publish = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (isDockedTop) {
        publishDockedRibbonBottom(rect.bottom);
        publishTopRightToolbarBottom(null);
        // Leave room for the DesignBar tabs row directly below the docked ribbon.
        const belowTabs = designBarBounds ? designBarBounds.bottom + 8 : 0;
        publishToolbarBottom(Math.max(rect.bottom + 40, belowTabs));
      } else if (chrome.phone) {
        publishDockedRibbonBottom(null);
        publishTopRightToolbarBottom(null);
        publishToolbarBottom(rect.bottom + 8);
      } else {
        publishDockedRibbonBottom(null);
        const clearance = computeFloatingRibbonClearance({
          rect,
          vw: window.innerWidth,
          drawerBump,
        });
        publishToolbarBottom(clearance.toolbarBottom);
        publishTopRightToolbarBottom(clearance.topRightBottom);
      }
    };
    publish();
    const raf = window.requestAnimationFrame(publish);
    const obs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(publish) : null;
    obs?.observe(el);
    el.addEventListener('transitionend', publish);
    window.addEventListener('resize', publish);
    return () => {
      window.cancelAnimationFrame(raf);
      obs?.disconnect();
      el.removeEventListener('transitionend', publish);
      window.removeEventListener('resize', publish);
    };
  }, [
    chrome.phone,
    isDockedTop,
    chrome.toolbarTop,
    tab,
    inSketch,
    buttonSize,
    viewport.vw,
    viewport.vh,
    drawerBump,
    left,
    top,
    measuredW,
    ribbonSize.width,
    ribbonSize.height,
    designBarBounds,
  ]);

  useEffect(() => {
    return () => {
      publishToolbarBottom(null);
      publishDockedRibbonBottom(null);
      publishTopRightToolbarBottom(null);
    };
  }, []);

  const isContextSuppressed = () =>
    isBarDraggingRef.current ||
    isItemDraggingRef.current ||
    performance.now() < suppressContextUntilRef.current;

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isLocked) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    // Don't start ribbon drag when clicking a button inside the header
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    isBarDraggingRef.current = true;
    suppressContextUntilRef.current = performance.now() + 800;
    setOpenDropdown(null);
    setContextMenu(null);

    const el = wrapRef.current;
    if (!el) {
      isBarDraggingRef.current = false;
      return;
    }
    const rect = el.getBoundingClientRect();
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;

    let nextPos: RibbonPos = pos;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const floor = Math.max(8, chrome.toolbarTop);
      const ceil = Math.max(floor + rect.height, vh - TIMELINE_HEIGHT_PX - 8);
      const maxX = Math.max(8, vw - rect.width - 8);
      const maxY = Math.max(floor, ceil - rect.height);

      let rawLeft = ev.clientX - offsetX;
      let rawTop = ev.clientY - offsetY;
      let dock: RibbonPos['dock'] = 'float';
      let centered = false;

      if (ev.clientY <= floor + 26) {
        dock = 'top';
        rawTop = floor;
      } else if (ev.clientY >= ceil - 26) {
        dock = 'bottom';
        rawTop = maxY;
      }

      const centerLeft = Math.round((vw - rect.width) / 2);
      if (dock !== 'float' && Math.abs(rawLeft - centerLeft) <= 22) {
        rawLeft = centerLeft;
        centered = true;
      }

      const clampedLeft = Math.round(Math.min(maxX, Math.max(8, rawLeft)));
      const clampedTop = Math.round(Math.min(maxY, Math.max(floor, rawTop)));
      nextPos = { ...pos, dock, x: clampedLeft, y: clampedTop, centered, dockedTop: false };
      setDragCoords({ left: clampedLeft, top: clampedTop });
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
      setDragCoords(null);
      setPos(nextPos);
      saveRibbonPos(nextPos);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Drag left/right edge of the Fusion ribbon to make it wider or narrower (opposite edge stays anchored)
  const beginResize = (edge: 'left' | 'right', event: ReactPointerEvent<HTMLDivElement>) => {
    if (isLocked || event.button !== 0 || chrome.phone) return;
    event.preventDefault();
    event.stopPropagation();
    const el = wrapRef.current;
    if (!el) return;
    const startRect = el.getBoundingClientRect();
    const startX = event.clientX;
    let finalWidth = Math.round(startRect.width);
    let finalLeft = Math.round(startRect.left);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (edge === 'right') {
        const maxW = Math.max(360, window.innerWidth - startRect.left - 8);
        finalWidth = Math.round(Math.min(maxW, Math.max(360, startRect.width + dx)));
        finalLeft = Math.round(startRect.left);
      } else {
        const maxW = Math.max(360, startRect.right - 8);
        finalWidth = Math.round(Math.min(maxW, Math.max(360, startRect.width - dx)));
        finalLeft = Math.round(startRect.right - finalWidth);
      }
      setResizeState({ left: finalLeft, width: finalWidth });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setResizeState(null);
      const updated: RibbonPos = { ...pos, x: finalLeft, width: finalWidth, centered: false };
      setPos(updated);
      saveRibbonPos(updated);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Hit-test which ribbon group (or TouchKeysBar) & slot index the pointer is over during item drag
  const computeRibbonDropTarget = (
    x: number,
    y: number,
    sourceKind?: RibbonDragSource['kind'],
  ): { groupId: string; index: number } | null => {
    const el = wrapRef.current;
    if (el) {
      const wrapRect = el.getBoundingClientRect();
      if (x >= wrapRect.left - 12 && x <= wrapRect.right + 12 && y >= wrapRect.top - 12 && y <= wrapRect.bottom + 12) {
        if (sourceKind === 'topbar-dd') {
          const topRow = el.querySelector<HTMLElement>('[data-ribbon-topbar-dd-row]');
          if (topRow) {
            const btnNodes = Array.from(topRow.querySelectorAll<HTMLElement>('[data-ribbon-topbar-dd-idx]'));
            let index = btnNodes.length;
            for (let i = 0; i < btnNodes.length; i += 1) {
              const r = btnNodes[i].getBoundingClientRect();
              if (x < r.left + r.width / 2) {
                index = i;
                break;
              }
            }
            return { groupId: '__topbar__', index };
          }
          return null;
        }
        const inlineRow = el.querySelector<HTMLElement>('[data-ribbon-inline-row]');
        if (inlineRow) {
          const btnNodes = Array.from(inlineRow.querySelectorAll<HTMLElement>('[data-ribbon-inline-idx]'));
          let index = btnNodes.length;
          for (let i = 0; i < btnNodes.length; i += 1) {
            const r = btnNodes[i].getBoundingClientRect();
            if (x < r.left + r.width / 2) {
              index = i;
              break;
            }
          }
          return { groupId: '__inline__', index };
        }
        const groupNodes = Array.from(el.querySelectorAll<HTMLElement>('[data-ribbon-group]'));
        for (const gNode of groupNodes) {
          const gRect = gNode.getBoundingClientRect();
          if (x >= gRect.left - 6 && x <= gRect.right + 6) {
            const groupId = gNode.dataset.ribbonGroup!;
            const btnNodes = Array.from(gNode.querySelectorAll<HTMLElement>('[data-ribbon-item-idx]'));
            let index = btnNodes.length;
            for (let i = 0; i < btnNodes.length; i += 1) {
              const r = btnNodes[i].getBoundingClientRect();
              if (x < r.left + r.width / 2) {
                index = i;
                break;
              }
            }
            return { groupId, index };
          }
        }
      }
    }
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
        return { groupId: 'touch-keys', index };
      }
    }
    return null;
  };

  // Global press-and-drag with pointer capture and contextmenu suppression on pen/touch
  const beginRibbonItemDrag = (source: RibbonDragSource, event: ReactPointerEvent) => {
    if (isLocked) return;
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const pointerId = event.pointerId;
    const isMouse = event.pointerType === 'mouse';
    const captureEl = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const startY = event.clientY;
    let lastX = startX;
    let lastY = startY;
    let started = false;
    let currentDrop: { groupId: string; index: number } | null = null;
    let dropReady = false;
    let lastKey = '__init__';
    let holdTimer: number | null = null;
    let settleTimer: number | null = null;

    const keyFor = (d: { groupId: string; index: number } | null) => (d ? `${d.groupId}:${d.index}` : 'remove');

    const scheduleSettle = (d: { groupId: string; index: number } | null, x: number, y: number) => {
      useTouchKeysStore.getState().setExternalDropIndex(d?.groupId === 'touch-keys' ? d.index : null);
      const k = keyFor(d);
      if (k !== lastKey) {
        lastKey = k;
        dropReady = false;
        if (settleTimer !== null) window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(() => {
          settleTimer = null;
          dropReady = true;
          setItemDrag({ source, x: lastX, y: lastY, dropTarget: currentDrop, dropReady: true });
        }, 120);
      }
      setItemDrag({ source, x, y, dropTarget: d, dropReady });
    };

    const activate = (x: number, y: number) => {
      if (started) return;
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
      if (source.kind === 'catalog') setOpenDropdown(null);
      currentDrop = computeRibbonDropTarget(x, y, source.kind);
      scheduleSettle(currentDrop, x, y);
    };

    if (isMouse) {
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        activate(lastX, lastY);
      }, 240);
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < (isMouse ? 10 : 8)) return;
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
        activate(ev.clientX, ev.clientY);
        return;
      }
      suppressContextUntilRef.current = performance.now() + 800;
      currentDrop = computeRibbonDropTarget(ev.clientX, ev.clientY, source.kind);
      scheduleSettle(currentDrop, ev.clientX, ev.clientY);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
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
      if (!started) return;
      isItemDraggingRef.current = false;
      suppressClickUntilRef.current = performance.now() + 300;
      suppressContextUntilRef.current = performance.now() + 500;
      setItemDrag(null);
      if (!dropReady) return;

      if (source.kind === 'topbar-dd') {
        if (currentDrop?.groupId === '__topbar__') {
          moveTopbarDropdown(source.tab, source.index, currentDrop.index);
        }
        return;
      }

      if (currentDrop?.groupId === 'touch-keys') {
        const dragTool = source.kind === 'inline' ? source.tool : source.tool;
        if (dragTool) {
          useTouchKeysStore.getState().insertItem({ kind: 'tool', toolId: dragTool.id }, currentDrop.index);
        }
        return;
      }

      if (source.kind === 'inline') {
        if (currentDrop?.groupId === '__inline__') {
          moveInlineItem(source.tab, source.index, currentDrop.index);
        } else if (!currentDrop && source.item.kind === 'tool') {
          removeInlineToolAt(source.tab, source.index);
        }
      } else if (source.kind === 'catalog') {
        if (currentDrop?.groupId === '__inline__') {
          insertInlineTool(tab, source.tool.id, source.groupId, currentDrop.index);
        } else if (currentDrop) {
          pinToolInGroup(currentDrop.groupId, source.tool.id, currentDrop.index);
        }
      } else if (source.kind === 'pinned') {
        if (currentDrop) {
          moveToolAcrossGroups(source.groupId, source.index, currentDrop.groupId, currentDrop.index);
        } else {
          unpinToolInGroup(source.groupId, source.tool.id);
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const openContextMenuAt = (x: number, y: number, items: ContextMenuState['items']) => {
    setContextMenu({
      x: Math.min(window.innerWidth - 220, Math.max(8, x)),
      y: Math.min(window.innerHeight - 200, Math.max(8, y)),
      items,
    });
  };

  const openGroupDef =
    openDropdown && openDropdown.groupId !== 'file' && openDropdown.groupId !== 'insert'
      ? [...solidGroups, ...sketchGroups].find((g) => g.id === openDropdown.groupId) ?? null
      : null;

  const computeDropdownStyle = (dd: OpenDropdownState): CSSProperties => {
    const menuW = 230;
    const estH = Math.min(viewport.vh * 0.65, 380);
    const openUp = dd.anchor.bottom + estH + 12 > viewport.vh;
    const ddLeft = Math.max(8, Math.min(viewport.vw - menuW - 8, dd.anchor.left));
    const ddTop = openUp ? Math.max(12, dd.anchor.top - estH - 6) : dd.anchor.bottom + 6;
    return {
      ...menuPanelStyle,
      position: 'fixed',
      left: ddLeft,
      top: ddTop,
      minWidth: menuW,
      maxHeight: '65vh',
      overflowY: 'auto',
      scrollbarWidth: 'thin',
      scrollbarColor: 'var(--gcad-border-strong) transparent',
      zIndex: surfaceZ,
    };
  };

  const toggleGroupDropdown = (groupId: string, buttonEl: HTMLButtonElement) => {
    const r = buttonEl.getBoundingClientRect();
    setOpenDropdown((prev) =>
      prev?.groupId === groupId
        ? null
        : { groupId, anchor: { left: r.left, top: r.top, bottom: r.bottom } },
    );
  };

  return (
    <>
      <style>{`
        .gcad-fusion-menu::-webkit-scrollbar { width: 5px; height: 5px; }
        .gcad-fusion-menu::-webkit-scrollbar-track { background: transparent; }
        .gcad-fusion-menu::-webkit-scrollbar-thumb {
          background: var(--gcad-border-strong);
          border-radius: 999px;
        }
        .gcad-fusion-menu::-webkit-scrollbar-thumb:hover {
          background: var(--gcad-text-muted);
        }
      `}</style>
      <div
        ref={wrapRef}
        data-ribbon-preset="fusion"
        data-ribbon-locked={isLocked ? 'true' : 'false'}
        onPointerDownCapture={raiseRibbon}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isContextSuppressed()) return;
          openContextMenuAt(e.clientX, e.clientY, buildToolbarContextMenuItems({ x: e.clientX, y: e.clientY }));
        }}
        style={{
          position: 'fixed',
          left: isDockedTop ? 0 : left,
          top: isDockedTop ? 0 : top,
          width: isDockedTop ? '100vw' : outerWidth,
          maxWidth: isDockedTop
            ? '100vw'
            : drawerBump > 0
              ? `calc(100vw - ${drawerBump + 12}px)`
              : 'calc(100vw - 16px)',
          transition: dragCoords || resizeState ? undefined : 'left 140ms ease, width 140ms ease',
          zIndex: surfaceZ,
          display: 'flex',
          flexDirection: 'column',
          borderRadius: isDockedTop ? 0 : 10,
          border: isDockedTop
            ? undefined
            : `1px solid ${dragCoords || resizeState ? cssVar('accent-border') : cssVar('border-strong')}`,
          ...(isDockedTop
            ? {
                borderTop: 'none',
                borderBottom: `1px solid ${cssVar('border-strong')}`,
                borderLeft: 'none',
                borderRight: 'none',
              }
            : {}),
          background:
            ribbonStyle.opacity === 0
              ? 'transparent'
              : ribbonStyle.opacity < 100
                ? `color-mix(in srgb, ${cssVar('chrome')} ${ribbonStyle.opacity}%, transparent)`
                : cssVar('chrome'),
          backdropFilter: ribbonStyle.opacity > 0 && ribbonStyle.opacity < 100 ? 'blur(8px)' : undefined,
          WebkitBackdropFilter: ribbonStyle.opacity > 0 && ribbonStyle.opacity < 100 ? 'blur(8px)' : undefined,
          boxShadow: dragCoords ? '0 10px 28px rgba(0,0,0,0.35)' : cssVar('shadow'),
          userSelect: 'none',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        {/* Left & right edge resize handles */}
        {!chrome.phone && !isDockedTop && !isLocked ? (
          <>
            <div
              role="separator"
              aria-label={t('chrB.ribbon.aria.resizeLeft')}
              title={t('ribbon.tip.resizeWidth')}
              onPointerDown={(e) => beginResize('left', e)}
              onDoubleClick={() => {
                const updated: RibbonPos = { ...pos, width: null };
                setPos(updated);
                saveRibbonPos(updated);
              }}
              style={{
                position: 'absolute',
                left: -3,
                top: 8,
                bottom: 8,
                width: 6,
                cursor: 'ew-resize',
                zIndex: 3,
              }}
            />
            <div
              role="separator"
              aria-label={t('chrB.ribbon.aria.resizeRight')}
              title={t('ribbon.tip.resizeWidth')}
              onPointerDown={(e) => beginResize('right', e)}
              onDoubleClick={() => {
                const updated: RibbonPos = { ...pos, width: null };
                setPos(updated);
                saveRibbonPos(updated);
              }}
              style={{
                position: 'absolute',
                right: -3,
                top: 8,
                bottom: 8,
                width: 6,
                cursor: 'ew-resize',
                zIndex: 3,
              }}
            />
          </>
        ) : null}

        {/* Top workspace tabs — ANY open space in this header row drags the ribbon (unless locked) */}
        <div
          role="tablist"
          aria-label={t('chrB.ribbon.aria.workspaces')}
          onPointerDown={beginDrag}
          onDoubleClick={(e) => {
            if (isLocked) return;
            if ((e.target as HTMLElement).closest('button')) return;
            const reset: RibbonPos = { ...pos, dock: 'top', x: 0, y: 0, centered: true };
            setPos(reset);
            saveRibbonPos(reset);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (isContextSuppressed()) return;
            openContextMenuAt(e.clientX, e.clientY, buildToolbarContextMenuItems({ x: e.clientX, y: e.clientY }));
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            padding: '2px 4px 0 3px',
            borderBottom: `1px solid ${cssVar('border')}`,
            cursor: isLocked ? 'default' : dragCoords ? 'grabbing' : 'grab',
            touchAction: 'none',
          }}
        >
          <div
            aria-hidden="true"
            title={
              isLocked
                ? t('ribbon.tip.locked')
                : t('chrB.ribbon.tip.dragHeader')
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 20,
              height: 22,
              color: isLocked ? cssVar('accent') : cssVar('text-faint'),
              marginRight: 1,
              touchAction: 'none',
            }}
          >
            {isLocked ? <Lock size={11} /> : <GripVertical size={13} />}
          </div>

          {([
            ['solid', t('ribbon.tab.solid')],
            ['sketch', t('ribbon.tab.sketch')],
          ] as const).map(([id, label]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setTab(id);
                  setOpenDropdown(null);
                }}
                style={{
                  height: 20,
                  padding: '0 6px',
                  border: 'none',
                  borderBottom: `2px solid ${active ? cssVar('accent') : 'transparent'}`,
                  background: 'transparent',
                  color: active ? cssVar('accent') : cssVar('text-muted'),
                  fontSize: 10.5,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            );
          })}

          {/* Open draggable middle spacer + optional compact Top Bar category dropdowns */}
          {ribbonStyle.dropdownPlacement === 'topbar' && ribbonStyle.topbarFreeMove ? (
            <div
              ref={topbarTrackRef}
              data-ribbon-topbar-free-track="true"
              style={{
                position: 'relative',
                flex: 1,
                minWidth: chrome.phone ? 24 : 80,
                height: 22,
                margin: '0 6px',
              }}
              title={isLocked ? t('ribbon.tip.locked') : t('ribbon.tip.dragEmpty')}
            >
              {topbarDropdownGroups.map((group, idx) => {
                const isOpen = openDropdown?.groupId === group.id;
                const label = titleCaseGroup(group.title);
                const tinyIcon = categoryDropdownIcon(group.id, 13);
                const fallbackFrac =
                  topbarDropdownGroups.length <= 1 ? 0.5 : idx / (topbarDropdownGroups.length - 1);
                const frac = topbarPos[group.id] ?? autoTopbarFrac[group.id] ?? fallbackFrac;
                return (
                  <button
                    key={`topbar-free:${group.id}`}
                    type="button"
                    aria-expanded={isOpen}
                    aria-label={t('chrB.ribbon.aria.groupMenu', { title: group.title })}
                    title={isLocked ? t('ribbon.tip.toolsMenu', { label }) : t('ribbon.tip.toolsMenuDragPos', { label })}
                    onPointerDown={(ev) => beginTopbarFreeDrag(group.id, ev)}
                    onClick={(e) => {
                      if (performance.now() < suppressClickUntilRef.current) return;
                      toggleGroupDropdown(group.id, e.currentTarget);
                    }}
                    style={{
                      position: 'absolute',
                      left: `${(frac * 100).toFixed(2)}%`,
                      top: 1,
                      transform: `translateX(-${(frac * 100).toFixed(2)}%)`,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: ribbonStyle.topbarShowLabels ? 3 : 2,
                      height: 20,
                      padding: ribbonStyle.topbarShowLabels ? '0 6px' : '0 5px',
                      borderRadius: 5,
                      cursor: isLocked ? 'pointer' : 'grab',
                      touchAction: 'none',
                      whiteSpace: 'nowrap',
                      border: `1px solid ${
                        isOpen
                          ? cssVar('accent-border')
                          : `color-mix(in srgb, ${group.color} 30%, transparent)`
                      }`,
                      background: isOpen
                        ? cssVar('accent-soft')
                        : `color-mix(in srgb, ${group.color} 10%, transparent)`,
                      color: isOpen ? cssVar('accent') : group.color,
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center' }}>{tinyIcon}</span>
                    {ribbonStyle.topbarShowLabels ? (
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          lineHeight: 1,
                          color: isOpen ? cssVar('accent') : cssVar('text-muted'),
                        }}
                      >
                        {label}
                      </span>
                    ) : null}
                    <span aria-hidden="true" style={{ fontSize: 8, lineHeight: 1, opacity: 0.85 }}>
                      ▾
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <>
              <div
                style={{ flex: 1, minWidth: chrome.phone ? 4 : 18, height: 22 }}
                title={isLocked ? t('ribbon.tip.locked') : t('ribbon.tip.dragMove')}
              />

              {ribbonStyle.dropdownPlacement === 'topbar' ? (
                <>
                  <div
                    data-ribbon-topbar-dd-row="true"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 2,
                      padding: '0 2px',
                      flexShrink: 0,
                    }}
                  >
                    {topbarDropdownGroups.map((group, idx) => {
                      const isOpen = openDropdown?.groupId === group.id;
                      const label = titleCaseGroup(group.title);
                      const tinyIcon = categoryDropdownIcon(group.id, 13);
                      const isDropBefore =
                        itemDrag?.dropTarget?.groupId === '__topbar__' && itemDrag.dropTarget.index === idx;
                      return (
                        <div
                          key={`topbar-dd:${group.id}`}
                          data-ribbon-topbar-dd-idx={idx}
                          style={{ display: 'inline-flex', alignItems: 'center' }}
                        >
                          {isDropBefore ? (
                            <div
                              aria-hidden="true"
                              style={{
                                width: itemDrag.dropReady ? 8 : 3,
                                height: 16,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                transition: 'width 120ms ease',
                              }}
                            >
                              <div style={{ width: 2, height: 14, borderRadius: 2, background: cssVar('accent') }} />
                            </div>
                          ) : null}
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={t('chrB.ribbon.aria.groupMenu', { title: group.title })}
                            title={isLocked ? t('ribbon.tip.toolsMenu', { label }) : t('ribbon.tip.toolsMenuDragReorder', { label })}
                            onPointerDown={(ev) =>
                              beginRibbonItemDrag(
                                {
                                  kind: 'topbar-dd',
                                  tab,
                                  index: idx,
                                  groupId: group.id,
                                  label: `${label} ▾`,
                                  icon: tinyIcon,
                                  color: group.color,
                                },
                                ev,
                              )
                            }
                            onClick={(e) => {
                              if (performance.now() < suppressClickUntilRef.current) return;
                              toggleGroupDropdown(group.id, e.currentTarget);
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: ribbonStyle.topbarShowLabels ? 3 : 2,
                              height: 20,
                              padding: ribbonStyle.topbarShowLabels ? '0 6px' : '0 5px',
                              borderRadius: 5,
                              cursor: 'pointer',
                              touchAction: 'none',
                              whiteSpace: 'nowrap',
                              border: `1px solid ${
                                isOpen
                                  ? cssVar('accent-border')
                                  : `color-mix(in srgb, ${group.color} 30%, transparent)`
                              }`,
                              background: isOpen
                                ? cssVar('accent-soft')
                                : `color-mix(in srgb, ${group.color} 10%, transparent)`,
                              color: isOpen ? cssVar('accent') : group.color,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center' }}>{tinyIcon}</span>
                            {ribbonStyle.topbarShowLabels ? (
                              <span
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  lineHeight: 1,
                                  color: isOpen ? cssVar('accent') : cssVar('text-muted'),
                                }}
                              >
                                {label}
                              </span>
                            ) : null}
                            <span aria-hidden="true" style={{ fontSize: 8, lineHeight: 1, opacity: 0.85 }}>
                              ▾
                            </span>
                          </button>
                        </div>
                      );
                    })}
                    {itemDrag?.dropTarget?.groupId === '__topbar__' &&
                    itemDrag.dropTarget.index >= topbarDropdownGroups.length ? (
                      <div
                        aria-hidden="true"
                        style={{
                          width: itemDrag.dropReady ? 8 : 3,
                          height: 16,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          transition: 'width 120ms ease',
                        }}
                      >
                        <div style={{ width: 2, height: 14, borderRadius: 2, background: cssVar('accent') }} />
                      </div>
                    ) : null}
                  </div>
                  <div
                    style={{ flex: 1, minWidth: chrome.phone ? 4 : 18, height: 22 }}
                    title={isLocked ? t('ribbon.tip.locked') : t('ribbon.tip.dragMove')}
                  />
                </>
              ) : null}
            </>
          )}

          {chrome.phone && inSketch ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 2 }}>
              <button
                type="button"
                aria-label={t('chrB.ribbon.aria.lookAtSketch')}
                title={t('toolbar.tip.lookAtSketch')}
                onClick={() => window.dispatchEvent(new CustomEvent('gcad:look-at-sketch'))}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 24,
                  height: 22,
                  padding: 0,
                  borderRadius: 5,
                  cursor: 'pointer',
                  border: `1px solid ${cssVar('border')}`,
                  background: 'transparent',
                  color: cssVar('text'),
                }}
              >
                <Eye size={13} />
              </button>
              <button
                type="button"
                aria-label={t('ribbon.finishSketch')}
                onClick={finishSketch}
                title={t('ribbon.finishSketch')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  height: 22,
                  padding: '0 8px',
                  borderRadius: 5,
                  cursor: 'pointer',
                  border: '1px solid #22c55e',
                  background: '#16a34a',
                  color: '#ffffff',
                  fontSize: 10.5,
                  fontWeight: 700,
                  letterSpacing: '0.03em',
                  whiteSpace: 'nowrap',
                }}
              >
                <Check size={12} strokeWidth={2.8} />
                <span>{t('chrB.ribbon.finishShort')}</span>
              </button>
            </div>
          ) : null}

          <button
            type="button"
            aria-label="Plugins menu"
            aria-expanded={openDropdown?.groupId === 'plugins'}
            title="Plugins"
            onClick={(e) => toggleGroupDropdown('plugins', e.currentTarget)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2,
              height: 22,
              padding: chrome.phone ? '0 4px' : '0 6px',
              border: 'none',
              background:
                openDropdown?.groupId === 'plugins'
                  ? `color-mix(in srgb, ${cssVar('palette-plugins')} 18%, transparent)`
                  : 'transparent',
              color:
                openDropdown?.groupId === 'plugins'
                  ? cssVar('palette-plugins')
                  : cssVar('text-muted'),
              borderRadius: 5,
              fontSize: chrome.phone ? 9.5 : 10.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            <Puzzle size={12} strokeWidth={2} />
            <span aria-hidden="true" style={{ fontSize: 8.5, lineHeight: 1 }}>▾</span>
          </button>

          <button
            type="button"
            aria-label={t('chrB.ribbon.aria.insertMenu')}
            aria-expanded={openDropdown?.groupId === 'insert'}
            onClick={(e) => toggleGroupDropdown('insert', e.currentTarget)}
            style={{
              height: 22,
              padding: chrome.phone ? '0 5px' : '0 8px',
              border: 'none',
              background: openDropdown?.groupId === 'insert' ? cssVar('accent-soft') : 'transparent',
              color: openDropdown?.groupId === 'insert' ? cssVar('accent') : cssVar('text-muted'),
              borderRadius: 5,
              fontSize: chrome.phone ? 9.5 : 10.5,
              fontWeight: 700,
              letterSpacing: '0.06em',
              cursor: 'pointer',
            }}
          >
            {t('ribbon.menu.insert')} ▾
          </button>

          <button
            type="button"
            aria-label={t('chrB.ribbon.aria.fileMenu')}
            aria-expanded={openDropdown?.groupId === 'file'}
            onClick={(e) => toggleGroupDropdown('file', e.currentTarget)}
            style={{
              height: 22,
              padding: chrome.phone ? '0 5px' : '0 8px',
              border: 'none',
              background: openDropdown?.groupId === 'file' ? cssVar('accent-soft') : 'transparent',
              color: openDropdown?.groupId === 'file' ? cssVar('accent') : cssVar('text-muted'),
              borderRadius: 5,
              fontSize: chrome.phone ? 9.5 : 10.5,
              fontWeight: 700,
              letterSpacing: '0.06em',
              cursor: 'pointer',
            }}
          >
            {t('ribbon.menu.file')} ▾
          </button>

          <button
            type="button"
            aria-label={isLocked ? t('ribbon.tip.unlock') : t('ribbon.tip.lock')}
            aria-pressed={isLocked}
            title={isLocked ? t('ribbon.tip.unlock') : t('ribbon.tip.lock')}
            onClick={toggleLocked}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 22,
              height: 22,
              padding: 0,
              border: 'none',
              borderRadius: 5,
              background: isLocked ? cssVar('accent-soft') : 'transparent',
              color: isLocked ? cssVar('accent') : cssVar('text-muted'),
              cursor: 'pointer',
            }}
          >
            {isLocked ? <Lock size={12} /> : <Unlock size={12} />}
          </button>

          <button
            type="button"
            disabled={isLocked}
            aria-label={pos.dockedTop ? t('chrB.ribbon.aria.undockFloating') : t('chrB.ribbon.aria.dockFullWidth')}
            aria-pressed={pos.dockedTop === true}
            title={
              isLocked
                ? t('chrB.ribbon.tip.unlockToChangeDock')
                : pos.dockedTop
                  ? t('chrB.ribbon.tip.undockFloating')
                  : t('chrB.ribbon.tip.dockFullWidth')
            }
            onClick={toggleDockedTop}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 22,
              height: 22,
              padding: 0,
              border: 'none',
              borderRadius: 5,
              background: pos.dockedTop ? cssVar('accent-soft') : 'transparent',
              color: isLocked ? cssVar('text-disabled') : pos.dockedTop ? cssVar('accent') : cssVar('text-muted'),
              cursor: isLocked ? 'not-allowed' : 'pointer',
              opacity: isLocked ? 0.55 : 1,
            }}
          >
            <PanelTop size={12} />
          </button>
        </div>

        {/* Curated Ribbon Groups Row + Pinned non-scrolling FINISH SKETCH */}
        <div
          role="toolbar"
          aria-label={t('chrB.ribbon.aria.fusionRibbon')}
          style={{
            display: 'flex',
            alignItems: 'stretch',
            minWidth: 0,
          }}
        >
          <div
            ref={toolsRowRef}
            className="gcad-scroll"
            style={{
              display: 'flex',
              alignItems: 'stretch',
              flex: 1,
              minWidth: 0,
              flexWrap: chrome.phone ? 'wrap' : 'nowrap',
              justifyContent: chrome.phone ? 'center' : 'flex-start',
              rowGap: chrome.phone ? 2 : 0,
              gap: 0,
              padding: '2px 2px 2px',
              overflowX: chrome.phone ? 'visible' : 'auto',
              scrollbarWidth: 'thin',
            }}
          >
          {ribbonStyle.dropdownPlacement === 'inline' && !ribbonStyle.inlineGrouped ? (
            <div
              data-ribbon-inline-row="true"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: itemGap,
                padding: '0 4px',
                minHeight: btnH,
                flexShrink: 0,
              }}
            >
              {inlineItems.map((entry, idx) => {
                const isDropBefore =
                  itemDrag?.dropTarget?.groupId === '__inline__' && itemDrag.dropTarget.index === idx;

                if (entry.kind === 'dropdown') {
                  const group = groupsById.get(entry.groupId);
                  if (!group) return null;
                  const isOpen = openDropdown?.groupId === group.id;
                  const groupIcon = categoryDropdownIcon(group.id);
                  const label = titleCaseGroup(group.title);
                  return (
                    <div
                      key={`inline-dd:${group.id}`}
                      data-ribbon-inline-idx={idx}
                      style={{ display: 'inline-flex', alignItems: 'center' }}
                    >
                      {isDropBefore ? (
                        <div
                          aria-hidden="true"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: itemDrag.dropReady ? 14 : 4,
                            height: btnH - 6,
                            transition: 'width 140ms ease, opacity 140ms ease',
                            opacity: itemDrag.dropReady ? 1 : 0.45,
                          }}
                        >
                          <div
                            style={{
                              width: 3,
                              height: btnH - 8,
                              borderRadius: 2,
                              background: cssVar('accent'),
                              boxShadow: itemDrag.dropReady ? `0 0 8px ${cssVar('accent')}` : undefined,
                            }}
                          />
                        </div>
                      ) : null}
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        aria-label={t('chrB.ribbon.aria.groupMenu', { title: group.title })}
                        title={t('ribbon.tip.toolsMenuDragMove', { label })}
                        onPointerDown={(ev) =>
                          beginRibbonItemDrag(
                            {
                              kind: 'inline',
                              tab,
                              index: idx,
                              item: entry,
                              label: `${label} ▾`,
                              icon: groupIcon,
                              color: group.color,
                            },
                            ev,
                          )
                        }
                        onClick={(e) => {
                          if (performance.now() < suppressClickUntilRef.current) return;
                          toggleGroupDropdown(group.id, e.currentTarget);
                        }}
                        onContextMenu={(ev) => {
                          ev.preventDefault();
                          ev.stopPropagation();
                          if (isContextSuppressed()) return;
                          openContextMenuAt(ev.clientX, ev.clientY, buildToolbarContextMenuItems({ x: ev.clientX, y: ev.clientY }));
                        }}
                        style={{
                          display: 'inline-flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: chrome.phone ? 0 : 4,
                          minWidth: btnMinW,
                          height: btnH,
                          padding: chrome.phone ? '2px 4px' : `3px ${Math.max(4, btnPadX)}px`,
                          borderRadius: 7,
                          cursor: 'pointer',
                          touchAction: 'none',
                          border: `1px solid ${
                            isOpen
                              ? cssVar('accent-border')
                              : `color-mix(in srgb, ${group.color} 34%, ${cssVar('border')})`
                          }`,
                          background: isOpen
                            ? cssVar('accent-soft')
                            : `color-mix(in srgb, ${group.color} 10%, transparent)`,
                          color: isOpen ? cssVar('accent') : cssVar('text'),
                        }}
                      >
                        <span
                          style={{
                            position: 'relative',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 2,
                            height: chrome.phone ? 16 : iconSizePx,
                            flexShrink: 0,
                            color: isOpen ? cssVar('accent') : group.color,
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: chrome.phone ? 16 : iconSizePx,
                              height: chrome.phone ? 16 : iconSizePx,
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-flex',
                                transform: Math.abs(scale - 1) > 0.05 ? `scale(${scale.toFixed(2)})` : undefined,
                              }}
                            >
                              {groupIcon}
                            </span>
                          </span>
                          <span
                            aria-hidden="true"
                            style={{
                              fontSize: Math.max(8, Math.round(9 * Math.min(1.4, scale))),
                              lineHeight: 1,
                              opacity: 0.85,
                            }}
                          >
                            ▾
                          </span>
                        </span>
                        {showToolLabels ? (
                          <span
                            style={{
                              fontSize: ribbonStyle.labelSize,
                              fontWeight: 600,
                              lineHeight: 1.1,
                              whiteSpace: 'nowrap',
                              color: isOpen ? cssVar('accent') : cssVar('text-muted'),
                            }}
                          >
                            {label}
                          </span>
                        ) : null}
                      </button>
                    </div>
                  );
                }

                const tool = allToolsById.get(entry.toolId);
                if (!tool) return null;
                const group = groupsById.get(entry.groupId);
                const color = toolColorById.get(tool.id) ?? group?.color ?? cssVar('palette-solid');
                const active =
                  (drawing && tool.id === drawTool) ||
                  activeToolId === tool.id ||
                  constraintTool === tool.id;
                const tooltip = tool.shortcut ? `${tTool(tool.id, tool.label)} (${tool.shortcut})` : tTool(tool.id, tool.label);
                return (
                  <div
                    key={`inline-tool:${tool.id}`}
                    data-ribbon-inline-idx={idx}
                    style={{ display: 'inline-flex', alignItems: 'center' }}
                  >
                    {isDropBefore ? (
                      <div
                        aria-hidden="true"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: itemDrag.dropReady ? 14 : 4,
                          height: btnH - 6,
                          transition: 'width 140ms ease, opacity 140ms ease',
                          opacity: itemDrag.dropReady ? 1 : 0.45,
                        }}
                      >
                        <div
                          style={{
                            width: 3,
                            height: btnH - 8,
                            borderRadius: 2,
                            background: cssVar('accent'),
                            boxShadow: itemDrag.dropReady ? `0 0 8px ${cssVar('accent')}` : undefined,
                          }}
                        />
                      </div>
                    ) : null}
                    <button
                      type="button"
                      aria-label={tTool(tool.id, tool.label)}
                      aria-pressed={active}
                      title={tooltip}
                      onPointerDown={(ev) =>
                        beginRibbonItemDrag(
                          {
                            kind: 'inline',
                            tab,
                            index: idx,
                            item: entry,
                            label: tTool(tool.id, tool.label),
                            icon: tool.icon,
                            color,
                            tool,
                          },
                          ev,
                        )
                      }
                      onClick={() => {
                        if (performance.now() < suppressClickUntilRef.current) return;
                        setOpenDropdown(null);
                        tool.start();
                      }}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (isContextSuppressed()) return;
                        openContextMenuAt(ev.clientX, ev.clientY, [
                          {
                            label: t('chrB.ribbon.removeToolFromRibbon', { label: tTool(tool.id, tool.label) }),
                            icon: <Trash2 size={14} />,
                            danger: true,
                            disabled: isLocked,
                            onClick: () => removeInlineToolAt(tab, idx),
                          },
                          ...buildToolbarContextMenuItems({ x: ev.clientX, y: ev.clientY }),
                        ]);
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: chrome.phone ? 0 : 4,
                        minWidth: btnMinW,
                        height: btnH,
                        padding: chrome.phone ? '2px 3px' : `3px ${btnPadX}px`,
                        borderRadius: 7,
                        cursor: 'pointer',
                        touchAction: 'none',
                        border: `1px solid ${active ? cssVar('accent-border') : 'transparent'}`,
                        background: active ? cssVar('accent-soft') : 'transparent',
                        color: active ? cssVar('accent') : cssVar('text'),
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: chrome.phone ? 16 : iconSizePx,
                          height: chrome.phone ? 16 : iconSizePx,
                          flexShrink: 0,
                          color: active
                            ? cssVar('accent')
                            : `color-mix(in srgb, ${color} 45%, ${cssVar('text-faint')})`,
                        }}
                      >
                        <span
                          style={{
                            display: 'inline-flex',
                            transform: Math.abs(scale - 1) > 0.05 ? `scale(${scale.toFixed(2)})` : undefined,
                          }}
                        >
                          {tool.icon}
                        </span>
                      </span>
                      {showToolLabels ? (
                        <span
                          style={{
                            fontSize: ribbonStyle.labelSize,
                            fontWeight: 500,
                            lineHeight: 1.1,
                            whiteSpace: 'nowrap',
                            color: active ? cssVar('accent') : cssVar('text-muted'),
                          }}
                        >
                          {tTool(tool.id, shortLabel(tool.label), { short: true })}
                        </span>
                      ) : null}
                    </button>
                  </div>
                );
              })}

              {itemDrag?.dropTarget?.groupId === '__inline__' && itemDrag.dropTarget.index >= inlineItems.length ? (
                <div
                  aria-hidden="true"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: itemDrag.dropReady ? 14 : 4,
                    height: btnH - 6,
                    transition: 'width 140ms ease, opacity 140ms ease',
                    opacity: itemDrag.dropReady ? 1 : 0.45,
                  }}
                >
                  <div
                    style={{
                      width: 3,
                      height: btnH - 8,
                      borderRadius: 2,
                      background: cssVar('accent'),
                      boxShadow: itemDrag.dropReady ? `0 0 8px ${cssVar('accent')}` : undefined,
                    }}
                  />
                </div>
              ) : null}
            </div>
          ) : (
            displayGroups.map((group, gIdx) => {
            const isOpen = openDropdown?.groupId === group.id;
            const inlineGroupedMode = ribbonStyle.dropdownPlacement === 'inline' && ribbonStyle.inlineGrouped;
            const hideFooterDropdown = ribbonStyle.dropdownPlacement !== 'bottom';
            const isLastGroup = gIdx === displayGroups.length - 1;
            const showDraggableDivider = !chrome.phone;
            const isDraggingThisDivider = dividerDrag?.groupId === group.id;
            const dividerHot = isDraggingThisDivider || hoveredDividerGroupId === group.id;
            const slackPx = isDraggingThisDivider ? dividerDrag.slackPx : 0;
            const groupIcon = inlineGroupedMode ? categoryDropdownIcon(group.id) : null;
            const groupLabel = titleCaseGroup(group.title);
            return (
              <Fragment key={group.id}>
              <div
                data-ribbon-group={group.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  padding: `0 ${Math.max(0, 3 + slackPx)}px 0 3px`,
                  borderRight:
                    !inlineGroupedMode && chrome.phone && gIdx < displayGroups.length - 1
                      ? `1px solid ${cssVar('border')}`
                      : 'none',
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: itemGap, minHeight: btnH }}>
                  {inlineGroupedMode ? (
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-label={t('chrB.ribbon.aria.groupMenu', { title: group.title })}
                      title={t('ribbon.tip.toolsMenu', { label: groupLabel })}
                      onClick={(e) => toggleGroupDropdown(group.id, e.currentTarget)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (isContextSuppressed()) return;
                        openContextMenuAt(ev.clientX, ev.clientY, buildToolbarContextMenuItems({ x: ev.clientX, y: ev.clientY }));
                      }}
                      style={{
                        display: 'inline-flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: chrome.phone ? 0 : 4,
                        minWidth: btnMinW,
                        height: btnH,
                        padding: chrome.phone ? '2px 4px' : `3px ${Math.max(4, btnPadX)}px`,
                        borderRadius: 7,
                        cursor: 'pointer',
                        touchAction: 'none',
                        border: `1px solid ${
                          isOpen
                            ? cssVar('accent-border')
                            : `color-mix(in srgb, ${group.color} 34%, ${cssVar('border')})`
                        }`,
                        background: isOpen
                          ? cssVar('accent-soft')
                          : `color-mix(in srgb, ${group.color} 10%, transparent)`,
                        color: isOpen ? cssVar('accent') : cssVar('text'),
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 2,
                          height: chrome.phone ? 16 : iconSizePx,
                          flexShrink: 0,
                          color: isOpen ? cssVar('accent') : group.color,
                        }}
                      >
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: chrome.phone ? 16 : iconSizePx,
                            height: chrome.phone ? 16 : iconSizePx,
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              transform: Math.abs(scale - 1) > 0.05 ? `scale(${scale.toFixed(2)})` : undefined,
                            }}
                          >
                            {groupIcon}
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          style={{
                            fontSize: Math.max(8, Math.round(9 * Math.min(1.4, scale))),
                            lineHeight: 1,
                            opacity: 0.85,
                          }}
                        >
                          ▾
                        </span>
                      </span>
                      {showToolLabels ? (
                        <span
                          style={{
                            fontSize: ribbonStyle.labelSize,
                            fontWeight: 600,
                            lineHeight: 1.1,
                            whiteSpace: 'nowrap',
                            color: isOpen ? cssVar('accent') : cssVar('text-muted'),
                          }}
                        >
                          {groupLabel}
                        </span>
                      ) : null}
                    </button>
                  ) : null}
                  {group.pinned.map((tool: SketchToolDef, idx: number) => {
                    const active =
                      (drawing && tool.id === drawTool) ||
                      activeToolId === tool.id ||
                      constraintTool === tool.id;
                    const toolColor = toolColorById.get(tool.id) ?? group.color;
                    const tooltip = tool.shortcut ? `${tTool(tool.id, tool.label)} (${tool.shortcut})` : tTool(tool.id, tool.label);
                    const isDropBefore =
                      itemDrag?.dropTarget?.groupId === group.id && itemDrag.dropTarget.index === idx;
                    return (
                      <div
                        key={`${group.id}:${tool.id}`}
                        data-ribbon-item-idx={idx}
                        style={{ display: 'inline-flex', alignItems: 'center' }}
                      >
                        {isDropBefore ? (
                          <div
                            aria-hidden="true"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: itemDrag.dropReady ? 14 : 4,
                              height: btnH - 6,
                              transition: 'width 140ms ease, opacity 140ms ease',
                              opacity: itemDrag.dropReady ? 1 : 0.45,
                            }}
                          >
                            <div
                              style={{
                                width: 3,
                                height: btnH - 8,
                                borderRadius: 2,
                                background: cssVar('accent'),
                                boxShadow: itemDrag.dropReady ? `0 0 8px ${cssVar('accent')}` : undefined,
                              }}
                            />
                          </div>
                        ) : null}
                        <button
                          type="button"
                          aria-label={tTool(tool.id, tool.label)}
                          aria-pressed={active}
                          title={tooltip}
                          onPointerDown={(ev) =>
                            beginRibbonItemDrag(
                              { kind: 'pinned', groupId: group.id, index: idx, tool, color: toolColor },
                              ev,
                            )
                          }
                          onClick={() => {
                            if (performance.now() < suppressClickUntilRef.current) return;
                            setOpenDropdown(null);
                            tool.start();
                          }}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            if (isContextSuppressed()) return;
                            openContextMenuAt(ev.clientX, ev.clientY, [
                              {
                                label: t('chrB.ribbon.removeToolFromRibbon', { label: tTool(tool.id, tool.label) }),
                                icon: <Trash2 size={14} />,
                                danger: true,
                                disabled: isLocked,
                                onClick: () => unpinToolInGroup(group.id, tool.id),
                              },
                              ...buildToolbarContextMenuItems({ x: ev.clientX, y: ev.clientY }),
                            ]);
                          }}
                          style={{
                            display: 'inline-flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: chrome.phone ? 0 : 4,
                            minWidth: btnMinW,
                            height: btnH,
                            padding: chrome.phone ? '2px 3px' : `3px ${btnPadX}px`,
                            borderRadius: 7,
                            cursor: 'pointer',
                            touchAction: 'none',
                            border: `1px solid ${active ? cssVar('accent-border') : 'transparent'}`,
                            background: active ? cssVar('accent-soft') : 'transparent',
                            color: active ? cssVar('accent') : cssVar('text'),
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: chrome.phone ? 16 : iconSizePx,
                              height: chrome.phone ? 16 : iconSizePx,
                              flexShrink: 0,
                              color: active
                                ? cssVar('accent')
                                : `color-mix(in srgb, ${toolColor} 45%, ${cssVar('text-faint')})`,
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-flex',
                                transform: Math.abs(scale - 1) > 0.05 ? `scale(${scale.toFixed(2)})` : undefined,
                              }}
                            >
                              {tool.icon}
                            </span>
                          </span>
                          {showToolLabels ? (
                            <span
                              style={{
                                fontSize: ribbonStyle.labelSize,
                                fontWeight: 500,
                                lineHeight: 1.1,
                                whiteSpace: 'nowrap',
                                color: active ? cssVar('accent') : cssVar('text-muted'),
                              }}
                            >
                              {tTool(tool.id, shortLabel(tool.label), { short: true })}
                            </span>
                          ) : null}
                        </button>
                      </div>
                    );
                  })}

                  {itemDrag?.dropTarget?.groupId === group.id && itemDrag.dropTarget.index >= group.pinned.length ? (
                    <div
                      aria-hidden="true"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: itemDrag.dropReady ? 14 : 4,
                        height: btnH - 6,
                        transition: 'width 140ms ease, opacity 140ms ease',
                        opacity: itemDrag.dropReady ? 1 : 0.45,
                      }}
                    >
                      <div
                        style={{
                          width: 3,
                          height: btnH - 8,
                          borderRadius: 2,
                          background: cssVar('accent'),
                          boxShadow: itemDrag.dropReady ? `0 0 8px ${cssVar('accent')}` : undefined,
                        }}
                      />
                    </div>
                  ) : null}
                </div>

                {/* Clickable group dropdown footer (only shown when placement === 'bottom') */}
                {!hideFooterDropdown ? (
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-label={t('chrB.ribbon.aria.groupMenu', { title: group.title })}
                    onClick={(e) => toggleGroupDropdown(group.id, e.currentTarget)}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      if (isContextSuppressed()) return;
                      const canHide = !isLocked && currentGroups.length > 1;
                      openContextMenuAt(ev.clientX, ev.clientY, [
                        {
                          label: `Hide ${titleCaseGroup(group.title)}`,
                          icon: <EyeOff size={14} />,
                          disabled: !canHide,
                          onClick: () => toggleGroupHidden(group.id),
                        },
                        ...buildToolbarContextMenuItems({ x: ev.clientX, y: ev.clientY }),
                      ]);
                    }}
                    style={{
                      marginTop: chrome.phone ? 1 : 2,
                      padding: chrome.phone ? '0 4px' : '1px 6px',
                      borderRadius: 4,
                      border: 'none',
                      background: isOpen ? cssVar('accent-soft') : 'transparent',
                      color: isOpen ? cssVar('accent') : cssVar('text-faint'),
                      fontSize: chrome.phone ? 8.5 : 9,
                      fontWeight: 700,
                      letterSpacing: '0.07em',
                      lineHeight: 1.3,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {group.title} ▾
                  </button>
                ) : null}
              </div>
              {showDraggableDivider ? (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t('chrB.ribbon.aria.resizeSection', { title: group.title })}
                  title={
                    isLocked
                      ? t('ribbon.tip.locked')
                      : t('chrB.ribbon.tip.dragResizeSection', { title: group.title })
                  }
                  onPointerDown={isLocked ? undefined : (e) => beginDividerDrag(group, e)}
                  onDoubleClick={isLocked ? undefined : () => resetGroupDivider(group.id)}
                  onMouseEnter={isLocked ? undefined : () => setHoveredDividerGroupId(group.id)}
                  onMouseLeave={
                    isLocked ? undefined : () => setHoveredDividerGroupId((cur) => (cur === group.id ? null : cur))
                  }
                  style={{
                    width: inlineGroupedMode ? 7 : 9,
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: isLocked ? 'default' : 'col-resize',
                    touchAction: 'none',
                    margin: '2px 0',
                  }}
                >
                  <div
                    style={{
                      width: !isLocked && dividerHot ? 3 : 1,
                      height: !isLocked && dividerHot ? '76%' : '86%',
                      borderRadius: 2,
                      background: !isLocked && dividerHot
                        ? cssVar('accent')
                        : inlineGroupedMode || isLastGroup
                          ? 'transparent'
                          : cssVar('border'),
                      transition: 'width 100ms ease, background-color 100ms ease',
                    }}
                  />
                </div>
              ) : null}
              </Fragment>
            );
          })
          )}
          </div>

          {inSketch && !chrome.phone ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                marginLeft: 'auto',
                padding: '0 6px 0 8px',
                borderLeft: `1px solid ${cssVar('border')}`,
                flexShrink: 0,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <button
                  type="button"
                  aria-label={t('chrB.ribbon.aria.lookAtSketch')}
                  title={t('toolbar.tip.lookAtSketch')}
                  onClick={() => window.dispatchEvent(new CustomEvent('gcad:look-at-sketch'))}
                  style={{
                    display: 'inline-flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    minWidth: Math.round(44 * scale),
                    height: btnH,
                    padding: '3px 6px',
                    borderRadius: 7,
                    cursor: 'pointer',
                    border: `1px solid ${cssVar('border')}`,
                    background: 'transparent',
                    color: cssVar('text'),
                  }}
                >
                  <Eye size={16} />
                  <span style={{ fontSize: 9.5, lineHeight: 1.1, color: cssVar('text-muted') }}>{t('chrB.ribbon.lookAt')}</span>
                </button>
                <button
                  type="button"
                  aria-label={t('ribbon.finishSketch')}
                  onClick={finishSketch}
                  title={t('ribbon.finishSketch')}
                  style={{
                    display: 'inline-flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    minWidth: Math.round(86 * scale),
                    height: Math.round(btnH + 4),
                    padding: '4px 12px',
                    borderRadius: 8,
                    cursor: 'pointer',
                    border: '1px solid #22c55e',
                    background: '#16a34a',
                    color: '#ffffff',
                    fontWeight: 700,
                    boxShadow: '0 2px 10px rgba(22, 163, 74, 0.35)',
                  }}
                >
                  <Check size={Math.max(18, Math.round(20 * scale))} strokeWidth={2.6} />
                  <span
                    style={{
                      fontSize: Math.max(9.5, Math.round(10 * scale)),
                      letterSpacing: '0.04em',
                      lineHeight: 1.1,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t('ribbon.finishSketch').toUpperCase()}
                  </span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Group Catalog Dropdown (supports drag-to-pin AND right-click Pin/Unpin) */}
      {openDropdown && openGroupDef ? (
        <div
          ref={dropdownRef}
          role="menu"
          aria-label={t('chrB.ribbon.aria.groupTools', { title: openGroupDef.title })}
          className="gcad-fusion-menu"
          style={computeDropdownStyle(openDropdown)}
          onPointerDownCapture={raiseRibbon}
        >
          {openGroupDef.all.map((tool) => {
            const active =
              (drawing && tool.id === drawTool) ||
              activeToolId === tool.id ||
              constraintTool === tool.id;
            const isPinned =
              ribbonStyle.dropdownPlacement === 'inline' && !ribbonStyle.inlineGrouped
                ? inlineItems.some((it) => it.kind === 'tool' && it.toolId === tool.id)
                : openGroupDef.pinned.some((p) => p.id === tool.id);
            return (
              <button
                key={tool.id}
                type="button"
                role="menuitem"
                aria-pressed={active}
                onMouseEnter={() => setHoveredItemId(tool.id)}
                onMouseLeave={() => setHoveredItemId(null)}
                onPointerDown={(ev) =>
                  beginRibbonItemDrag(
                    { kind: 'catalog', groupId: openGroupDef.id, tool, color: openGroupDef.color },
                    ev,
                  )
                }
                onClick={() => {
                  if (performance.now() < suppressClickUntilRef.current) return;
                  setOpenDropdown(null);
                  tool.start();
                }}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  openContextMenuAt(ev.clientX, ev.clientY, [
                    isPinned
                      ? {
                          label: t('chrB.ribbon.removeFromRibbon'),
                          icon: <Trash2 size={14} />,
                          danger: true,
                          disabled: isLocked,
                          onClick: () =>
                            ribbonStyle.dropdownPlacement === 'inline' && !ribbonStyle.inlineGrouped
                              ? removeInlineToolById(tab, tool.id)
                              : unpinToolInGroup(openGroupDef.id, tool.id),
                        }
                      : {
                          label: t('chrB.ribbon.pinToGroupRibbon', { title: openGroupDef.title }),
                          icon: <Pin size={14} />,
                          disabled: isLocked,
                          onClick: () =>
                            ribbonStyle.dropdownPlacement === 'inline' && !ribbonStyle.inlineGrouped
                              ? insertInlineTool(tab, tool.id, openGroupDef.id)
                              : pinToolInGroup(openGroupDef.id, tool.id),
                        },
                    ...(isLocked
                      ? [
                          {
                            label: t('chrB.ribbon.unlockToolbar'),
                            icon: <Unlock size={14} />,
                            onClick: toggleLocked,
                          },
                        ]
                      : []),
                  ]);
                }}
                style={{
                  ...menuItemStyle({ active, disabled: false, hovered: hoveredItemId === tool.id, compact: false }),
                  borderLeft: `3px solid ${openGroupDef.color}`,
                  paddingLeft: 8,
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', color: openGroupDef.color, flex: 'none' }}>
                  {tool.icon}
                </span>
                <span style={{ flex: 1 }}>{tTool(tool.id, tool.label)}</span>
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
                        setOpenDropdown(null);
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
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Puzzle size={11} strokeWidth={2} />
                    </span>
                  );
                })() : null}
                {isPinned ? (
                  <Pin size={11} style={{ color: cssVar('accent'), opacity: 0.85, flexShrink: 0 }} />
                ) : null}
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
              </button>
            );
          })}
          {openGroupDef.id === 'solid-inspect' || openGroupDef.id === 'sketch-inspect' ? (
            <>
              <div style={menuDividerStyle} />
              <MenuItem
                compact={false}
                onClick={() => {
                  setOpenDropdown(null);
                  useVariablesWindow.getState().show();
                }}
              >
                <span style={{ display: 'inline-flex', color: cssVar('palette-analysis') }}>
                  <FxMark size={15} />
                </span>
                <span>{t('chrB.menu.variables')}</span>
              </MenuItem>
            </>
          ) : null}
          {openGroupDef.id === 'solid-plugins' ? (
            <>
              <div style={menuDividerStyle} />
              <MenuItem
                compact={false}
                onClick={() => {
                  setOpenDropdown(null);
                  usePluginsWindow.getState().show();
                }}
              >
                <span style={{ display: 'inline-flex', color: cssVar('palette-plugins') }}>
                  <Puzzle size={15} />
                </span>
                <span>Plugins…</span>
              </MenuItem>
            </>
          ) : null}
        </div>
      ) : null}

      {/* PLUGINS Header Dropdown — subtle top-right puzzle menu for extra plugins + Plugins manager */}
      {openDropdown?.groupId === 'plugins' ? (
        <div
          ref={dropdownRef}
          role="menu"
          aria-label="Plugins"
          className="gcad-fusion-menu"
          style={computeDropdownStyle(openDropdown)}
          onPointerDownCapture={raiseRibbon}
        >
          {pluginTools.length > 0 ? (
            pluginTools.map((tool) => {
              const active = activeToolId === tool.id;
              const toolColor = tool.customColor ?? cssVar('palette-plugins');
              return (
                <button
                  key={tool.id}
                  type="button"
                  role="menuitem"
                  aria-pressed={active}
                  onMouseEnter={() => setHoveredItemId(tool.id)}
                  onMouseLeave={() => setHoveredItemId(null)}
                  onClick={() => {
                    setOpenDropdown(null);
                    tool.start();
                  }}
                  style={{
                    ...menuItemStyle({ active, disabled: false, hovered: hoveredItemId === tool.id, compact: false }),
                    borderLeft: `3px solid ${toolColor}`,
                    paddingLeft: 8,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', color: toolColor, flex: 'none' }}>
                    {tool.icon}
                  </span>
                  <span style={{ flex: 1 }}>{tTool(tool.id, tool.label)}</span>
                  {tool.pluginId ? (
                    <span
                      role="button"
                      tabIndex={-1}
                      title={`Edit ${tool.label} plugin`}
                      aria-label={`Edit ${tool.label} plugin`}
                      onPointerDown={(ev) => ev.stopPropagation()}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        ev.preventDefault();
                        setOpenDropdown(null);
                        usePluginsWindow.getState().show(tool.pluginId!);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 19,
                        height: 19,
                        borderRadius: 4,
                        background: cssVar('section-bg'),
                        color: cssVar('palette-plugins'),
                        border: `1px solid ${cssVar('border')}`,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <Puzzle size={11} strokeWidth={2} />
                    </span>
                  ) : null}
                </button>
              );
            })
          ) : (
            <div style={{ padding: '6px 10px', fontSize: 11.5, color: cssVar('text-muted') }}>
              No extra plugins enabled
            </div>
          )}
          <div style={menuDividerStyle} />
          <MenuItem
            compact={false}
            onClick={() => {
              setOpenDropdown(null);
              usePluginsWindow.getState().show();
            }}
          >
            <span style={{ display: 'inline-flex', color: cssVar('palette-plugins') }}>
              <Puzzle size={15} />
            </span>
            <span>Plugins…</span>
          </MenuItem>
        </div>
      ) : null}

      {/* INSERT Dropdown — import / insert / assets / Fusion library */}
      {openDropdown?.groupId === 'insert' ? (
        <div
          ref={dropdownRef}
          role="menu"
          aria-label={t('chrB.ribbon.aria.insert')}
          style={computeDropdownStyle(openDropdown)}
          onPointerDownCapture={raiseRibbon}
        >
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); openSettings('import-export', 'import'); }}>
            <FolderUp size={15} /><span>{t('chrB.menu.importEllipsis')}</span>
          </MenuItem>
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); openSettings('import-export', 'insert'); }}>
            <PackagePlus size={15} /><span>{t('chrB.menu.insertIntoDesign')}</span>
          </MenuItem>
          <div style={menuDividerStyle} />
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); useAssetStore.getState().openPage(); }}>
            <AssetsIcon size={15} /><span>{t('chrB.menu.assetsEllipsis')}</span>
          </MenuItem>
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); void useFusionLibraryStore.getState().openPage(); }}>
            <FusionLibraryIcon size={15} /><span>{t('chrB.menu.myFusionLibrary')}</span>
          </MenuItem>
        </div>
      ) : null}

      {/* FILE Dropdown */}
      {openDropdown?.groupId === 'file' ? (
        <div
          ref={dropdownRef}
          role="menu"
          aria-label={t('toolbar.menu.file')}
          style={computeDropdownStyle(openDropdown)}
          onPointerDownCapture={raiseRibbon}
        >
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); void newGcadDocument(); }}>
            <FilePlus2 size={15} /><span>{t('chrB.menu.newPart')}</span>
          </MenuItem>
          <div style={menuDividerStyle} />
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); void exportGcadFile(); }}>
            <Save size={15} /><span>{t('chrB.menu.exportKrno')}</span>
          </MenuItem>
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); openSettings('import-export', 'export'); }}>
            <Download size={15} /><span>{t('chrB.menu.exportEllipsis')}</span>
          </MenuItem>
          <div style={menuDividerStyle} />
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); usePrintStore.getState().open(); }}>
            <PrintIcon size={15} /><span>{t('chrB.menu.print3dEllipsis')}</span>
          </MenuItem>
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); usePrintProfileStore.getState().openPage(); }}>
            <PrintProfilesIcon size={15} /><span>{t('chrB.menu.printProfilesEllipsis')}</span>
          </MenuItem>
          <div style={menuDividerStyle} />
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); useVariablesWindow.getState().show(); }}>
            <span style={{ display: 'inline-flex', color: cssVar('palette-analysis') }}>
              <FxMark size={15} />
            </span>
            <span>{t('chrB.menu.variables')}</span>
          </MenuItem>
          <MenuItem compact={false} onClick={() => { setOpenDropdown(null); usePluginsWindow.getState().show(); }}>
            <span style={{ display: 'inline-flex', color: cssVar('palette-plugins') }}>
              <Puzzle size={15} />
            </span>
            <span>Plugins…</span>
          </MenuItem>
        </div>
      ) : null}

      {/* Floating item drag ghost */}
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
          <span style={{ display: 'inline-flex', color: itemDrag.source.color }}>
            {itemDrag.source.kind === 'inline' || itemDrag.source.kind === 'topbar-dd'
              ? itemDrag.source.icon
              : allToolsById.get(itemDrag.source.tool.id)?.icon ?? itemDrag.source.tool.icon}
          </span>
          <span>
            {itemDrag.source.kind === 'inline' || itemDrag.source.kind === 'topbar-dd'
              ? itemDrag.source.label
              : tTool(itemDrag.source.tool.id, itemDrag.source.tool.label)}
          </span>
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
                : itemDrag.source.kind === 'pinned' ||
                    (itemDrag.source.kind === 'inline' && itemDrag.source.item.kind === 'tool')
                  ? t('chrB.drag.releaseToRemove')
                  : t('common.cancel')
              : t('chrB.drag.hold')}
          </span>
        </div>
      ) : null}

      {/* Quick Ribbon Appearance Floating Window (opens below ribbon, draggable anywhere) */}
      {stylePopover ? (
        <div
          ref={stylePopoverRef}
          role="dialog"
          aria-label={t('chrB.ribbon.aria.appearance')}
          onPointerDownCapture={raiseRibbon}
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            left: stylePopover.x,
            top: stylePopover.y,
            width: 252,
            padding: 0,
            gap: 0,
            overflow: 'hidden',
            zIndex: surfaceZ + 1,
          }}
        >
          <div
            onPointerDown={beginStylePopoverDrag}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '7px 8px 7px 6px',
              borderBottom: `1px solid ${cssVar('border')}`,
              cursor: 'grab',
              touchAction: 'none',
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <GripVertical size={13} style={{ color: cssVar('text-faint') }} />
              <span style={{ fontSize: 12, fontWeight: 700, color: cssVar('text') }}>{t('chrB.ribbon.appearance')}</span>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                onClick={resetRibbonStyle}
                title={t('ribbon.tip.resetAppearance')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 6px',
                  borderRadius: 5,
                  border: `1px solid ${cssVar('border')}`,
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                <RotateCcw size={11} />
                <span>{t('common.reset')}</span>
              </button>
              <button
                type="button"
                aria-label={t('chrB.ribbon.aria.closeAppearance')}
                title={t('common.close')}
                onClick={() => setStylePopover(null)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 22,
                  height: 22,
                  padding: 0,
                  borderRadius: 5,
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                }}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          <div
            className="gcad-fusion-menu"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 12,
              maxHeight: 'min(72vh, 520px)',
              overflowY: 'auto',
              scrollbarWidth: 'thin',
              scrollbarColor: `${cssVar('border-strong')} transparent`,
            }}
          >

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
              Visible Categories ({tab === 'sketch' ? t('ribbon.tab.sketch') : t('ribbon.tab.solid')})
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {allTabGroups.map((group) => {
                const visible = !hiddenGroupsSet.has(group.id);
                const onlyVisibleLeft = visible && currentGroups.length <= 1;
                const disabled = isLocked || onlyVisibleLeft;
                return (
                  <button
                    key={group.id}
                    type="button"
                    aria-pressed={visible}
                    disabled={disabled}
                    title={
                      isLocked
                        ? t('ribbon.tip.locked')
                        : onlyVisibleLeft
                          ? 'Keep at least one category visible'
                          : visible
                            ? `Hide ${titleCaseGroup(group.title)}`
                            : `Show ${titleCaseGroup(group.title)}`
                    }
                    onClick={() => toggleGroupHidden(group.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      height: 23,
                      padding: '0 7px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: visible ? 600 : 500,
                      cursor: disabled ? 'not-allowed' : 'pointer',
                      opacity: disabled ? 0.55 : 1,
                      border: `1px solid ${
                        visible
                          ? `color-mix(in srgb, ${group.color} 55%, ${cssVar('border')})`
                          : cssVar('border')
                      }`,
                      background: visible
                        ? `color-mix(in srgb, ${group.color} 15%, transparent)`
                        : 'transparent',
                      color: visible ? cssVar('text') : cssVar('text-muted'),
                    }}
                  >
                    <span style={{ display: 'inline-flex', color: visible ? group.color : cssVar('text-faint') }}>
                      {categoryDropdownIcon(group.id, 11)}
                    </span>
                    <span>{titleCaseGroup(group.title)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12,
              color: cssVar('text'),
              cursor: 'pointer',
            }}
          >
            <span>{t('chrB.ribbon.showTextLabels')}</span>
            <input
              type="checkbox"
              checked={ribbonStyle.showLabels}
              onChange={(e) => setRibbonStyle({ showLabels: e.target.checked })}
              style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span style={{ fontSize: 11.5, color: cssVar('text-muted') }}>{t('chrB.ribbon.categoryDropdowns')}</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
              {([
                ['bottom', t('chrB.ribbon.placement.below')],
                ['inline', t('chrB.ribbon.placement.inline')],
                ['topbar', t('chrB.ribbon.placement.topbar')],
              ] as const).map(([id, label]) => {
                const active = ribbonStyle.dropdownPlacement === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRibbonStyle({ dropdownPlacement: id })}
                    style={{
                      height: 24,
                      padding: '0 4px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                      border: `1px solid ${active ? cssVar('accent-border') : cssVar('border')}`,
                      background: active ? cssVar('accent-soft') : 'transparent',
                      color: active ? cssVar('accent') : cssVar('text-muted'),
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {ribbonStyle.dropdownPlacement === 'inline' ? (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingLeft: 8,
                fontSize: 11.5,
                color: cssVar('text-muted'),
                cursor: 'pointer',
              }}
            >
              <span>{t('chrB.ribbon.groupToolsExpand')}</span>
              <input
                type="checkbox"
                checked={ribbonStyle.inlineGrouped}
                onChange={(e) => setRibbonStyle({ inlineGrouped: e.target.checked })}
                style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
              />
            </label>
          ) : null}

          {ribbonStyle.dropdownPlacement === 'topbar' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingLeft: 8 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 11.5,
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                }}
              >
                <span>{t('chrB.ribbon.showCategoryNames')}</span>
                <input
                  type="checkbox"
                  checked={ribbonStyle.topbarShowLabels}
                  onChange={(e) => setRibbonStyle({ topbarShowLabels: e.target.checked })}
                  style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
              </label>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 11.5,
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                }}
              >
                <span>{t('chrB.ribbon.freeMoveTopBar')}</span>
                <input
                  type="checkbox"
                  checked={ribbonStyle.topbarFreeMove}
                  onChange={(e) => setRibbonStyle({ topbarFreeMove: e.target.checked })}
                  style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
              </label>
            </div>
          ) : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span style={{ color: cssVar('text-muted') }}>{t('chrB.ribbon.iconSize')}</span>
              <span style={{ fontFamily: 'ui-monospace, monospace', color: cssVar('text') }}>{buttonSize} px</span>
            </div>
            <input
              type="range"
              aria-label={t('chrB.ribbon.aria.iconSize')}
              min={MIN_TOOLBAR_BUTTON_SIZE}
              max={MAX_TOOLBAR_BUTTON_SIZE}
              step={1}
              value={buttonSize}
              onChange={(e) => setButtonSize(Number(e.target.value))}
              style={{ width: '100%', accentColor: cssVar('accent'), cursor: 'pointer' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, opacity: ribbonStyle.showLabels ? 1 : 0.45 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span style={{ color: cssVar('text-muted') }}>{t('chrB.ribbon.textSize')}</span>
              <span style={{ fontFamily: 'ui-monospace, monospace', color: cssVar('text') }}>{ribbonStyle.labelSize} px</span>
            </div>
            <input
              type="range"
              aria-label={t('chrB.ribbon.aria.textSize')}
              min={6}
              max={24}
              step={1}
              disabled={!ribbonStyle.showLabels}
              value={ribbonStyle.labelSize}
              onChange={(e) => setRibbonStyle({ labelSize: Number(e.target.value) })}
              style={{ width: '100%', accentColor: cssVar('accent'), cursor: ribbonStyle.showLabels ? 'pointer' : 'not-allowed' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span style={{ color: cssVar('text-muted') }}>{t('chrB.ribbon.iconSpacing')}</span>
              <span style={{ fontFamily: 'ui-monospace, monospace', color: cssVar('text') }}>{ribbonStyle.iconSpacing} px</span>
            </div>
            <input
              type="range"
              aria-label={t('chrB.ribbon.aria.iconSpacing')}
              min={0}
              max={32}
              step={1}
              value={ribbonStyle.iconSpacing}
              onChange={(e) => setRibbonStyle({ iconSpacing: Number(e.target.value) })}
              style={{ width: '100%', accentColor: cssVar('accent'), cursor: 'pointer' }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span style={{ color: cssVar('text-muted') }}>{t('chrB.ribbon.bgOpacity')}</span>
              <span style={{ fontFamily: 'ui-monospace, monospace', color: cssVar('text') }}>{ribbonStyle.opacity}%</span>
            </div>
            <input
              type="range"
              aria-label={t('chrB.ribbon.aria.bgOpacity')}
              min={0}
              max={100}
              step={5}
              value={ribbonStyle.opacity}
              onChange={(e) => setRibbonStyle({ opacity: Number(e.target.value) })}
              style={{ width: '100%', accentColor: cssVar('accent'), cursor: 'pointer' }}
            />
          </div>
          </div>
        </div>
      ) : null}

      {/* Right-click context menu */}
      {contextMenu ? (
        <div
          ref={contextMenuRef}
          role="menu"
          aria-label={t('chrB.ribbon.aria.options')}
          onPointerDownCapture={raiseRibbon}
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            minWidth: 200,
            zIndex: surfaceZ,
          }}
        >
          {contextMenu.items.map((item, idx) => (
            <MenuItem
              key={idx}
              compact={false}
              disabled={item.disabled}
              danger={item.danger}
              onClick={() => {
                if (item.disabled) return;
                setContextMenu(null);
                item.onClick();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </MenuItem>
          ))}
        </div>
      ) : null}
    </>
  );
}
