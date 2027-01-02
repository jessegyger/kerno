/**
 * Floating list of sketches and bodies.
 * Each row is only as wide as its name. A long list scrolls inside the panel, above the timeline.
 * One click highlights. A double click opens the sketch.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { kernelAcceptsModelEdits, useKernelStore } from '../kernel/client';
import { useSketchStore } from '../sketch/store';
import { readSketch, type SketchCornerRelation, type SketchImageCanvas, type SketchMirrorRelation, type SketchOffsetRelation, type SketchPatternRelation, type SketchSvgGroup } from '../sketch/model';
import type { SketchText } from '../sketch/text';
import { cornerDisplayTitle, cornerKindIndex, cornerMemberIds, selectCornerGeometry } from '../sketch/cornerRelation';
import { mirrorDisplayTitle, mirrorIndex, mirrorMemberIds, selectMirrorGeometry } from '../sketch/mirrorRelation';
import { offsetDisplayTitle, offsetMemberIds, selectOffsetGeometry } from '../sketch/offsetRelation';
import { patternDisplayTitle, patternKindIndex, patternMemberIds, selectPatternGeometry } from '../sketch/patternRelation';
import { resetSvgGroupFromAsset, useAssetPlaceStore } from '../sketch/assetPlaceSession';
import { duplicateSketchText, duplicateSolidText, stepTextUndo, useTextSession } from '../sketch/textSession';
import { sketchesAtPlayhead } from '../sketch/visibility';
import { sketchIsFullyConstrained } from '../sketch/dragLock';
import { ArrowDownToLine, ArrowUpDown, Box, Check, ChevronDown, ChevronRight, Copy, Download, Eye, EyeOff, FileCode2, FilePlus2, Focus, Image as ImageIcon, Lock, Orbit, Palette, Pencil, Plus, Printer, Redo2, SlidersHorizontal, Star, Type, Undo2 } from 'lucide-react';
import { newDesignFromBody } from '../core/io/fileActions';
import { useSettingsStore } from './settingsStore';
import { toggleFeatureRepresentation } from './featureMenu';
import { HistoryMenu } from './HistoryMenu';
import {
  raiseSurface,
  releaseSurface,
  useRegisterSurfaceRect,
  useSurfaceZIndex,
} from './windowFocus';
import { usePrintStore } from '../print/printStore';
import { tDefaultName, useT } from '../i18n';
import {
  COMMON_NOZZLE_SIZES_MM,
  NO_PRINT_PROFILE_ID,
  defaultLayerHeightForNozzle,
  documentProfileLabel,
  effectiveLayerHeightMm,
  effectiveNozzleMm,
  layerHeightsForNozzle,
  profileMaterials,
  resolveBodyPrintProfile,
  type DocumentPrintProfile,
} from '../print/printProfiles';
import { usePrintProfileStore } from '../session/printProfileStore';
import { usePrintOrientationStore } from '../print/printOrientationSession';
import { PrintProfileQuickAdd } from './PrintProfileQuickAdd';
import {
  bodyIdsOf,
  curvesOf,
  featureIdOf,
  featureIdsOf,
  pickedFaceOf,
  selectedCanvasOf,
  selectedSvgGroupOf,
  useSelectionStore,
} from '../session/selection';
import { useCalibrateStore } from '../solid/calibrateSession';
import '../solid/move';
import { useMoveStore } from '../solid/moveSession';
import { bodyValueForSolidId, getActivePluginDef, usePluginToolStore } from '../plugins/session';
import { useSketchPatternPathStore } from '../sketch/patternPathSession';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';
import type { FeatureNode, SectionAnalysis } from '../core/document/types';
import {
  deriveAppearanceAssignments,
  formatAppearanceAssignmentLabel,
} from '../core/appearance/assignments';
import { useAppearanceStore } from './appearanceSession';
import { browserBodyRows, type BrowserBodyRow } from './browserBodies';
import { useDesignStore } from '../session/designStore';
import { SketchMark } from './marks';
import { MenuItem, menuDividerStyle, menuPanelStyle } from './Menu';
import { toast } from './Toast';
import { cssVar } from './theme';
import { TIMELINE_HEIGHT_PX, useChromeInsets } from './chromeLayout';

type BrowserMenu =
  | { kind: 'sketch'; id: string; name: string; x: number; y: number }
  | { kind: 'sketchText'; sketchId: string; text: SketchText; x: number; y: number }
  | { kind: 'solidText'; feature: FeatureNode; label: string; x: number; y: number }
  | { kind: 'svgGroup'; sketchId: string; group: SketchSvgGroup; x: number; y: number }
  | { kind: 'canvas'; sketchId: string; canvas: SketchImageCanvas; x: number; y: number }
  | { kind: 'body'; id: string; name: string; visible: boolean; deletable: boolean; x: number; y: number }
  | { kind: 'appearance'; id: string; bodyId: string; bodyName: string; isLinked: boolean; label: string; x: number; y: number }
  | { kind: 'analysis'; item: SectionAnalysis; x: number; y: number }
  | { kind: 'construction'; feature: FeatureNode; x: number; y: number }
  | { kind: 'pattern'; sketchId: string; pattern: SketchPatternRelation; title: string; x: number; y: number }
  | { kind: 'corner'; sketchId: string; relation: SketchCornerRelation; title: string; x: number; y: number }
  | { kind: 'mirror'; sketchId: string; relation: SketchMirrorRelation; title: string; x: number; y: number }
  | { kind: 'offset'; sketchId: string; relation: SketchOffsetRelation; title: string; x: number; y: number }
  | { kind: 'printProfile'; id: string; label: string; isDefault: boolean; materialIdx?: number; x: number; y: number }
  | { kind: 'bodyPrintProfile'; bodyId: string; label: string; x: number; y: number }
  | { kind: 'section'; section: 'settings' | 'sketches' | 'bodies'; x: number; y: number };

const EMPTY_ANALYSES: readonly SectionAnalysis[] = [];

function PatternKindIcon({ kind }: { kind: 'rect' | 'circ' | 'path' }) {
  const common = {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    'aria-hidden': true as const,
    style: { flex: 'none' as const, color: cssVar('accent') },
  };
  if (kind === 'path') {
    return (
      <svg {...common}>
        <path d="M2.5 13 C4.5 8.5 7.5 7.5 13.5 3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.8 1.6" opacity="0.7" />
        <circle cx="3.5" cy="11.2" r="1.65" fill="currentColor" />
        <circle cx="8" cy="7.3" r="1.55" fill="none" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="12.5" cy="3.5" r="1.55" fill="none" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }
  if (kind === 'circ') {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.8 1.8" opacity="0.65" />
        <circle cx="8" cy="8" r="1.1" fill="currentColor" />
        <circle cx="8" cy="2.8" r="1.65" fill="currentColor" />
        <circle cx="12.5" cy="10.6" r="1.55" fill="none" stroke="currentColor" strokeWidth="1.25" />
        <circle cx="3.5" cy="10.6" r="1.55" fill="none" stroke="currentColor" strokeWidth="1.25" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="2" y="2" width="4.5" height="4.5" rx="0.9" fill="currentColor" />
      <rect x="9.5" y="2" width="4.5" height="4.5" rx="0.9" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <rect x="2" y="9.5" width="4.5" height="4.5" rx="0.9" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <rect x="9.5" y="9.5" width="4.5" height="4.5" rx="0.9" fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

function CornerKindIcon({ kind }: { kind: 'fillet' | 'chamfer' }) {
  const common = { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, 'aria-hidden': true as const };
  return (
    <svg {...common}>
      {kind === 'fillet' ? (
        <path d="M3 13 V7 Q3 3 7 3 H13" />
      ) : (
        <path d="M3 13 V8 L8 3 H13" />
      )}
    </svg>
  );
}

function MirrorKindIcon() {
  const common = {
    width: 12,
    height: 12,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    'aria-hidden': true as const,
    style: { flex: 'none' as const, color: cssVar('accent') },
  };
  return (
    <svg {...common}>
      <path d="M2 3 L8 8 L2 13" />
      <path d="M14 3 L8 8 L14 13" />
      <path d="M8 2 V14" />
    </svg>
  );
}

function OffsetKindIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} aria-hidden>
      <path d="M3 11 L8 4 L13 11" />
      <path d="M5 13 L8 8.5 L11 13" opacity="0.7" />
    </svg>
  );
}

/** Straight horizontal drop bar with angled end-stoppers (`>─────<`) between Browser rows. */
function DropInsertionLine() {
  return (
    <div
      aria-hidden
      style={{
        display: 'flex',
        alignItems: 'center',
        height: 6,
        margin: '-2px 2px',
        pointerEvents: 'none',
        color: cssVar('accent'),
      }}
    >
      <svg width="6" height="8" viewBox="0 0 6 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
        <path d="M1 1 L5 4 L1 7" />
      </svg>
      <div style={{ flex: 1, height: 2, background: 'currentColor', borderRadius: 1, margin: '0 -1px' }} />
      <svg width="6" height="8" viewBox="0 0 6 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
        <path d="M5 1 L1 4 L5 7" />
      </svg>
    </div>
  );
}

function PatternBrowserRow({
  title,
  kind,
  selected,
  hidden,
  onMenu,
  onSelect,
  onEdit,
  onHover,
  onLeave,
}: {
  title: string;
  kind: 'rect' | 'circ' | 'path' | 'fillet' | 'chamfer' | 'mirror' | 'offset';
  selected: boolean;
  hidden: boolean;
  onMenu: (event: MouseEvent<HTMLDivElement>) => void;
  onSelect: () => void;
  onEdit: () => void;
  onHover?: () => void;
  onLeave?: () => void;
}) {
  const t = useT();
  return (
    <div
      style={{ ...chip(selected, hidden), marginLeft: 19 }}
      onContextMenu={onMenu}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
    >
      <button
        type="button"
        aria-label={title}
        title={t('chrA.browser.doubleClickEdit', { title })}
        onClick={onSelect}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onEdit();
        }}
        style={{ ...nameBtn(selected), paddingLeft: 6 }}
      >
        {kind === 'offset' ? (
          <OffsetKindIcon />
        ) : kind === 'mirror' ? (
          <MirrorKindIcon />
        ) : kind === 'fillet' || kind === 'chamfer' ? (
          <CornerKindIcon kind={kind} />
        ) : (
          <PatternKindIcon kind={kind} />
        )}
        <span style={label}>{title}</span>
      </button>
    </div>
  );
}

const BROWSER_OPEN_STORAGE_KEY = 'kerno:browser-open:';
const DEFAULT_BROWSER_OPEN = {
  settings: true,
  sketches: true,
  bodies: true,
  construction: true,
  analysis: true,
};
type BrowserOpenState = typeof DEFAULT_BROWSER_OPEN;

function loadBrowserOpenState(docId: string | undefined): BrowserOpenState {
  if (!docId || typeof window === 'undefined') return DEFAULT_BROWSER_OPEN;
  try {
    const raw = window.localStorage.getItem(`${BROWSER_OPEN_STORAGE_KEY}${docId}`);
    if (!raw) return DEFAULT_BROWSER_OPEN;
    const parsed = JSON.parse(raw) as Partial<BrowserOpenState>;
    return { ...DEFAULT_BROWSER_OPEN, ...parsed };
  } catch {
    return DEFAULT_BROWSER_OPEN;
  }
}

function saveBrowserOpenState(docId: string | undefined, state: BrowserOpenState): void {
  if (!docId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${BROWSER_OPEN_STORAGE_KEY}${docId}`, JSON.stringify(state));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

const BROWSER_BODIES_FIRST_STORAGE_KEY = 'kerno:browser-bodies-first';

export function loadBrowserBodiesFirst(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(BROWSER_BODIES_FIRST_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveBrowserBodiesFirst(bodiesFirst: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BROWSER_BODIES_FIRST_STORAGE_KEY, bodiesFirst ? '1' : '0');
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export function shouldSwapBrowserSections(opts: {
  draggingFirst: boolean;
  pointerY: number;
  otherRect: { top: number; bottom: number };
}): boolean {
  const { draggingFirst, pointerY, otherRect } = opts;
  return draggingFirst ? pointerY > otherRect.top + 4 : pointerY < otherRect.bottom - 4;
}

export function Browser() {
  const t = useT();
  const surfaceId = 'chrome:browser';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const browserAsideRef = useRef<HTMLElement | null>(null);
  useRegisterSurfaceRect(surfaceId, browserAsideRef, true);
  const raiseBrowser = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId]);

  const document = useDocumentStore((s) => s.document);
  const undo = useDocumentStore((s) => s.undo);
  const redo = useDocumentStore((s) => s.redo);
  const undoMany = useDocumentStore((s) => s.undoMany);
  const redoMany = useDocumentStore((s) => s.redoMany);
  const canUndo = useDocumentStore((s) => s.canUndo);
  const canRedo = useDocumentStore((s) => s.canRedo);
  const undoStack = useDocumentStore((s) => s.undoStack);
  const redoStack = useDocumentStore((s) => s.redoStack);
  const [historyMenu, setHistoryMenu] = useState<{ x: number; y: number } | null>(null);
  const [printProfileQuickAdd, setPrintProfileQuickAdd] = useState<{
    x: number;
    y: number;
    assignBodyIds?: string[];
    editProfile?: DocumentPrintProfile;
  } | null>(null);
  const [printProfileSubmenuOpen, setPrintProfileSubmenuOpen] = useState(false);
  const waiting = useKernelStore((s) => s.hydratedFromCache);
  const features = document.features;
  const rollbackIndex = document.rollbackIndex;
  const bodies = document.bodies;
  const rawAnalyses = document.analyses;
  const appearanceAssignments = useMemo(() => deriveAppearanceAssignments(document), [document]);
  const appearanceActive = useAppearanceStore((s) => s.active);
  const appearanceEditingGroupId = useAppearanceStore((s) => s.editingGroupId);
  const appearanceHoveredGroupId = useAppearanceStore((s) => s.hoveredGroupId);
  const appearanceBrowserSelectedGroupId = useAppearanceStore((s) => s.browserSelectedGroupId);
  const appearanceHideAll = useAppearanceStore((s) => s.hideAllAppearances);
  const appearanceHiddenGroupIds = useAppearanceStore((s) => s.hiddenGroupIds);
  const setAppearanceHoveredGroupId = useAppearanceStore((s) => s.setHoveredGroupId);
  const setAppearanceBrowserSelectedGroupId = useAppearanceStore((s) => s.setBrowserSelectedGroupId);
  const toggleHideAllAppearances = useAppearanceStore((s) => s.toggleHideAllAppearances);
  const toggleAppearanceGroupHidden = useAppearanceStore((s) => s.toggleGroupHidden);
  const analyses = rawAnalyses ?? EMPTY_ANALYSES;
  const solids = useKernelStore((s) => s.solids);
  const generation = useKernelStore((s) => s.generation);
  const setFeatureVisible = useDocumentStore((s) => s.setFeatureVisible);
  const setFeaturesVisible = useDocumentStore((s) => s.setFeaturesVisible);
  const setBodyVisible = useDocumentStore((s) => s.setBodyVisible);
  const setBodiesVisible = useDocumentStore((s) => s.setBodiesVisible);
  const setAnalysisVisible = useDocumentStore((s) => s.setAnalysisVisible);
  const openSketch = useSketchStore((s) => s.openSketch);
  const solverReady = useSketchStore((s) => s.solverReady);
  const selectedId = useSelectionStore((s) => featureIdOf(s.items));
  const pickedFaceBodyId = useSelectionStore((s) => pickedFaceOf(s.items)?.bodyId ?? null);
  const selectionItems = useSelectionStore((s) => s.items);
  const selectedBodyIds = useMemo(() => bodyIdsOf(selectionItems), [selectionItems]);
  const selectedFeatureIds = useMemo(() => featureIdsOf(selectionItems), [selectionItems]);
  const selectedCanvas = useMemo(() => selectedCanvasOf(selectionItems), [selectionItems]);
  const selectedSvgGroup = useMemo(() => selectedSvgGroupOf(selectionItems), [selectionItems]);
  const clickBody = useSelectionStore((s) => s.clickBody);
  const setBodies = useSelectionStore((s) => s.setBodies);
  const clickFeature = useSelectionStore((s) => s.clickFeature);
  const setFeatures = useSelectionStore((s) => s.setFeatures);
  const moveActive = useMoveStore((s) => s.active);
  const moveTarget = useMoveStore((s) => s.target);
  const moveBodyIds = useMoveStore((s) => s.bodyIds);
  const toggleMoveBody = useMoveStore((s) => s.toggleBodyPick);
  const hoveredFaceBodyId = useSelectionStore((s) => s.hoveredFaceBody);
  const select = useSelectionStore((s) => s.selectFeature);
  const hover = useSelectionStore((s) => s.hoverFeature);
  const sectionActive = useSectionAnalysisStore((s) => s.active);
  const sectionEditingId = useSectionAnalysisStore((s) => s.editingId);
  const sectionHoveredFace = useSectionAnalysisStore((s) => s.hoveredFace);
  const constructionActive = useConstructionPlaneStore((s) => s.active);
  const constructionEditingId = useConstructionPlaneStore((s) => s.editingId);
  const constructionHoveredFace = useConstructionPlaneStore((s) => s.hoveredFace);
  const pluginToolActive = usePluginToolStore((s) => s.active);
  const pluginToolId = usePluginToolStore((s) => s.pluginId);
  const pluginToolPickMode = usePluginToolStore((s) => s.pickMode);
  const pluginToolValues = usePluginToolStore((s) => s.values);
  const pluginHoverBodyId = usePluginToolStore((s) => s.hoverBodyId);
  const pluginToggleBody = usePluginToolStore((s) => s.toggleBody);
  const pluginPickBody = usePluginToolStore((s) => s.pickBody);
  const pluginSetHoverBodyId = usePluginToolStore((s) => s.setHoverBodyId);
  const combineActive = pluginToolActive && pluginToolId === 'combine';
  const combineTargets = useMemo(() => {
    if (!combineActive) return [] as string[];
    const t = pluginToolValues.target as { bodyId?: string } | null | undefined;
    return t?.bodyId ? [t.bodyId] : [];
  }, [combineActive, pluginToolValues.target]);
  const combineTools = useMemo(() => {
    if (!combineActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.tools)
      ? (pluginToolValues.tools as Array<{ bodyId?: string }>)
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [combineActive, pluginToolValues.tools]);
  const combineHoveredBodyId = combineActive ? pluginHoverBodyId : null;
  const combineToggleBodyPick = (bodyId: string) => {
    if (!combineActive) return;
    const bv = bodyValueForSolidId(bodyId);
    if (pluginToolPickMode?.kind === 'body') {
      pluginPickBody(pluginToolPickMode.inputId, bv);
    } else {
      pluginToggleBody('tools', bv);
    }
  };
  const combineSetHoveredBody = pluginSetHoverBodyId;
  const patRectActive = pluginToolActive && pluginToolId === 'pattern-rect';
  const patRectType: 'bodies' | 'faces' = pluginToolValues.type === 'faces' ? 'faces' : 'bodies';
  const patRectBodyIds = useMemo(() => {
    if (!patRectActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as Array<{ bodyId?: string }>)
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [patRectActive, pluginToolValues.bodies]);
  const patRectHoveredBodyId = patRectActive ? pluginHoverBodyId : null;
  const patRectHoveredFace = null as { bodyId: string; faceName: string } | null;
  const patRectToggleBodyPick = (bodyId: string) => {
    if (!patRectActive) return;
    pluginToggleBody('bodies', bodyValueForSolidId(bodyId));
  };
  const patRectSetHoveredBody = pluginSetHoverBodyId;
  const patCircActive = pluginToolActive && pluginToolId === 'pattern-circ';
  const patCircType: 'bodies' | 'faces' =
    patCircActive && pluginToolValues.type === 'faces' ? 'faces' : 'bodies';
  const patCircBodyIds = useMemo(() => {
    if (!patCircActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as Array<{ bodyId?: string }>)
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [patCircActive, pluginToolValues.bodies]);
  const patCircHoveredBodyId = patCircActive ? pluginHoverBodyId : null;
  const patCircHoveredFace = null as { bodyId: string; faceName: string } | null;
  const patCircToggleBodyPick = (bodyId: string) => {
    if (!patCircActive) return;
    pluginToggleBody('bodies', bodyValueForSolidId(bodyId));
  };
  const patCircSetHoveredBody = pluginSetHoverBodyId;
  const patPathActive = pluginToolActive && pluginToolId === 'pattern-path';
  const patPathType: 'bodies' | 'faces' = patPathActive && pluginToolValues.type === 'faces' ? 'faces' : 'bodies';
  const patPathBodyIds = useMemo(() => {
    if (!patPathActive) return [] as string[];
    const list = Array.isArray(pluginToolValues.bodies)
      ? (pluginToolValues.bodies as { bodyId?: string }[])
      : [];
    return list.map((b) => b?.bodyId ?? '').filter(Boolean);
  }, [patPathActive, pluginToolValues.bodies]);
  const patPathHoveredBodyId = patPathActive ? pluginHoverBodyId : null;
  const patPathHoveredFace = null as { bodyId: string; faceName: string } | null;
  const patPathToggleBodyPick = (bodyId: string) => {
    if (!patPathActive) return;
    pluginToggleBody('bodies', bodyValueForSolidId(bodyId));
  };
  const patPathSetHoveredBody = pluginSetHoverBodyId;
  const docId = document.id;
  const [open, setOpen] = useState<BrowserOpenState>(() => loadBrowserOpenState(docId));
  const prevDocIdRef = useRef<string | undefined>(docId);
  useEffect(() => {
    if (prevDocIdRef.current !== docId) {
      prevDocIdRef.current = docId;
      setOpen(loadBrowserOpenState(docId));
      return;
    }
    saveBrowserOpenState(docId, open);
  }, [docId, open]);
  const [bodiesFirst, setBodiesFirst] = useState<boolean>(() => loadBrowserBodiesFirst());
  useEffect(() => {
    saveBrowserBodiesFirst(bodiesFirst);
  }, [bodiesFirst]);
  const [sectionDrag, setSectionDrag] = useState<{
    section: 'sketches' | 'bodies';
    swapReady: boolean;
    x: number;
    y: number;
  } | null>(null);
  const sketchesSectionRef = useRef<HTMLElement>(null);
  const bodiesSectionRef = useRef<HTMLElement>(null);
  const suppressSectionClickRef = useRef(false);
  const [expandedPrintProfiles, setExpandedPrintProfiles] = useState<Record<string, boolean>>({});
  const [expandedPrinterBodyGroups, setExpandedPrinterBodyGroups] = useState<Record<string, boolean>>({});
  const [expandedSketches, setExpandedSketches] = useState<Record<string, boolean>>({});
  const [expandedBodies, setExpandedBodies] = useState<Record<string, boolean>>({});
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const drawerWidth = useDesignStore((s) => s.drawerWidth);
  const chrome = useChromeInsets();
  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window === 'undefined' ? 1280 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  /**
   * Step aside for the design drawer so both can be open on a wide screen. On a narrow
   * one there is no room, and the drawer covers the browser instead of pushing it off.
   */
  const drawerBump = drawerOpen && windowWidth - drawerWidth >= 380 ? drawerWidth : 0;
  const [menu, setMenu] = useState<BrowserMenu | null>(null);
  const [renamingBodyId, setRenamingBodyId] = useState<string | null>(null);
  const [renamingSketchId, setRenamingSketchId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameDoneRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const bodyAnchorRef = useRef<string | null>(null);
  const sketchAnchorRef = useRef<string | null>(null);
  const planeAnchorRef = useRef<string | null>(null);
  const [dragBodyId, setDragBodyId] = useState<string | null>(null);
  const [dropBodyTarget, setDropBodyTarget] = useState<{
    bodyId: string;
    after: boolean;
    groupProfileId?: string;
  } | null>(null);
  const [dropPrinterGroupId, setDropPrinterGroupId] = useState<string | null>(null);
  const [dragSketchId, setDragSketchId] = useState<string | null>(null);
  const [dropSketchGap, setDropSketchGap] = useState<number | null>(null);
  const editingSolidTextId = useTextSession((s) =>
    s.active && s.mode === 'solid' ? s.editingFeatureId : null,
  );
  const sketches = useMemo(() => {
    const raw = sketchesAtPlayhead({ features, rollbackIndex });
    const order = document.sketchOrder;
    if (!order || order.length === 0 || raw.length <= 1) return raw;
    const rank = new Map<string, number>();
    order.forEach((id, idx) => rank.set(id, idx));
    return raw
      .map((s, naturalIdx) => ({ s, r: rank.get(s.id) ?? Number.MAX_SAFE_INTEGER, naturalIdx }))
      .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.naturalIdx - b.naturalIdx))
      .map((entry) => entry.s);
  }, [features, rollbackIndex, document.sketchOrder]);
  const solidTextFeatures = useMemo(() => {
    const activeFeatures = rollbackIndex != null ? features.slice(0, rollbackIndex) : features;
    return activeFeatures.filter((feature) => feature.type === 'solid.text' && !feature.suppressed);
  }, [features, rollbackIndex]);
  const constructionPlanes = features.filter(
    (feature) =>
      feature.type === 'construction.offsetPlane' ||
      feature.type === 'construction.anglePlane' ||
      feature.type === 'construction.midplane' ||
      feature.type === 'construction.planeAlongPath' ||
      feature.type === 'construction.planeTwoEdges' ||
      feature.type === 'construction.planeThreePoints' ||
      feature.type === 'construction.planeTangent',
  );
  const bodyList = browserBodyRows(bodies, solids, generation, document.bodyOrder);

  const rangeIdsBetween = (orderedIds: readonly string[], anchorId: string | null, targetId: string): string[] => {
    if (!anchorId) return [targetId];
    const a = orderedIds.indexOf(anchorId);
    const b = orderedIds.indexOf(targetId);
    if (a < 0 || b < 0) return [targetId];
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    return orderedIds.slice(lo, hi + 1);
  };

  const reorderBodyToGap = (sourceId: string, gapIndex: number) => {
    const currentOrder = bodyList.map((b) => b.id);
    const fromIdx = currentOrder.indexOf(sourceId);
    if (fromIdx < 0 || gapIndex === fromIdx || gapIndex === fromIdx + 1) return;
    const nextOrder = currentOrder.filter((id) => id !== sourceId);
    const insertIdx = gapIndex > fromIdx ? gapIndex - 1 : gapIndex;
    nextOrder.splice(insertIdx, 0, sourceId);
    if (nextOrder.every((id, i) => id === currentOrder[i])) return;
    useDocumentStore.getState().dispatch({
      type: 'body.reorder',
      version: 1,
      params: { order: nextOrder },
      meta: { source: 'ui', label: 'Reorder Bodies' },
    });
  };

  const reorderSketchToGap = (sourceId: string, gapIndex: number) => {
    const currentOrder = sketches.map((s) => s.id);
    const fromIdx = currentOrder.indexOf(sourceId);
    if (fromIdx < 0 || gapIndex === fromIdx || gapIndex === fromIdx + 1) return;
    const nextOrder = currentOrder.filter((id) => id !== sourceId);
    const insertIdx = gapIndex > fromIdx ? gapIndex - 1 : gapIndex;
    nextOrder.splice(insertIdx, 0, sourceId);
    if (nextOrder.every((id, i) => id === currentOrder[i])) return;
    useDocumentStore.getState().dispatch({
      type: 'sketch.reorder',
      version: 1,
      params: { order: nextOrder },
      meta: { source: 'ui', label: 'Reorder Sketches' },
    });
  };

  // Clicking anywhere outside an appearance row (or pressing Escape) clears its highlight.
  useEffect(() => {
    if (!appearanceBrowserSelectedGroupId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[data-browser-appearance-row]') || target?.closest?.('[role="menu"]')) return;
      setAppearanceBrowserSelectedGroupId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAppearanceBrowserSelectedGroupId(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [appearanceBrowserSelectedGroupId, setAppearanceBrowserSelectedGroupId]);

  useEffect(() => {
    if (!renamingBodyId && !renamingSketchId) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renamingBodyId, renamingSketchId]);

  useEffect(() => {
    if (renamingBodyId && !bodyList.some((b) => b.id === renamingBodyId)) {
      setRenamingBodyId(null);
    }
  }, [renamingBodyId, bodyList]);

  const startBodyRename = (id: string, name: string) => {
    renameDoneRef.current = false;
    setMenu(null);
    setRenamingSketchId(null);
    setRenamingBodyId(id);
    setRenameDraft(name);
    select(id);
  };

  const duplicateBodies = (ids: string[]) => {
    setMenu(null);
    if (ids.length === 0 || !kernelAcceptsModelEdits()) return;
    const takenBodyNames = bodyList.map((b) => b.name);
    const copySourceNames = ids.map((id) => bodyList.find((b) => b.id === id)?.name ?? id);
    const beforeCount = useDocumentStore.getState().document.features.length;
    useDocumentStore.getState().dispatch({
      type: 'solid.move',
      version: 1,
      params: {
        target: 'body',
        body: ids[0],
        ...(ids.length > 1 ? { bodies: ids } : {}),
        tx: '0 mm',
        ty: '0 mm',
        tz: '0 mm',
        rx: '0 deg',
        ry: '0 deg',
        rz: '0 deg',
        copy: true,
        copySourceNames,
        takenBodyNames,
      },
      meta: { source: 'ui', label: ids.length > 1 ? `Duplicate ${ids.length} Bodies` : 'Duplicate Body' },
    });
    const afterFeatures = useDocumentStore.getState().document.features;
    if (afterFeatures.length > beforeCount) {
      const added = afterFeatures[afterFeatures.length - 1];
      const newBodyIds = added?.outputs?.bodies ?? [];
      if (newBodyIds.length > 0) {
        useSelectionStore.getState().setBodies(newBodyIds);
      }
    }
  };

  const startSketchRename = (id: string, name: string) => {
    renameDoneRef.current = false;
    setMenu(null);
    setRenamingBodyId(null);
    setRenamingSketchId(id);
    setRenameDraft(name);
    select(id);
  };

  const cancelBodyRename = () => {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    setRenamingBodyId(null);
  };

  const commitBodyRename = () => {
    if (renameDoneRef.current || !renamingBodyId) return;
    renameDoneRef.current = true;
    const id = renamingBodyId;
    const trimmed = renameDraft.trim();
    setRenamingBodyId(null);
    if (!trimmed) return;
    const currentBody = bodyList.find((b) => b.id === id);
    const existingMeta = bodies[id];
    if (
      currentBody &&
      trimmed === currentBody.name &&
      existingMeta &&
      (!id.includes('#') || existingMeta.name === trimmed)
    ) {
      return;
    }
    if (!kernelAcceptsModelEdits()) return;
    const takenNames = bodyList.filter((b) => b.id !== id).map((b) => b.name);
    useDocumentStore.getState().dispatch({
      type: 'body.rename',
      version: 1,
      params: { id, name: trimmed, takenNames },
      meta: { source: 'ui', label: 'Rename Body' },
    });
  };

  const cancelSketchRename = () => {
    if (renameDoneRef.current) return;
    renameDoneRef.current = true;
    setRenamingSketchId(null);
  };

  const commitSketchRename = () => {
    if (renameDoneRef.current || !renamingSketchId) return;
    renameDoneRef.current = true;
    const id = renamingSketchId;
    const trimmed = renameDraft.trim();
    setRenamingSketchId(null);
    if (!trimmed || !kernelAcceptsModelEdits()) return;
    const current = sketches.find((sketch) => sketch.id === id);
    if (current && current.name === trimmed) return;
    useDocumentStore.getState().dispatch({
      type: 'feature.rename',
      version: 1,
      params: { id, name: trimmed },
      meta: { source: 'ui', label: 'Rename Sketch' },
    });
  };

  useEffect(() => {
    if (!menu) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  const deleteSketches = (ids: string[]) => {
    if (!kernelAcceptsModelEdits() || ids.length === 0) return;
    const activeSketch = useSketchStore.getState().sketchId;
    if (activeSketch && ids.includes(activeSketch)) {
      useSketchStore.getState().finishSketch();
    }
    const commands = ids.map((id) => ({
      type: 'feature.delete' as const,
      version: 1 as const,
      params: { id },
      meta: { source: 'ui' as const, label: 'Delete Sketch' },
    }));
    if (commands.length === 1) {
      useDocumentStore.getState().dispatch(commands[0]!);
    } else {
      useDocumentStore.getState().dispatchTransaction({
        label: `Delete ${commands.length} Sketches`,
        commands,
      });
    }
    const remaining = featureIdsOf(useSelectionStore.getState().items).filter((fid) => !ids.includes(fid));
    useSelectionStore.getState().setFeatures(remaining);
    setMenu(null);
  };

  const deleteBodies = (ids: string[]) => {
    if (!kernelAcceptsModelEdits() || ids.length === 0) return;
    const commands = ids.map((id) => ({
      type: 'body.delete' as const,
      version: 1 as const,
      params: { id },
      meta: { source: 'ui' as const, label: 'Delete Body' },
    }));
    if (commands.length === 1) {
      useDocumentStore.getState().dispatch(commands[0]!);
    } else {
      useDocumentStore.getState().dispatchTransaction({
        label: `Delete ${commands.length} Bodies`,
        commands,
      });
    }
    const remainingBodies = bodyIdsOf(useSelectionStore.getState().items).filter((bid) => !ids.includes(bid));
    useSelectionStore.getState().setBodies(remainingBodies);
    const remainingFeatures = featureIdsOf(useSelectionStore.getState().items).filter((fid) => !ids.includes(fid));
    useSelectionStore.getState().setFeatures(remainingFeatures);
    setMenu(null);
  };

  const deleteAnalysis = (id: string) => {
    if (!kernelAcceptsModelEdits()) return;
    if (useSectionAnalysisStore.getState().editingId === id) {
      useSectionAnalysisStore.getState().close();
    }
    useDocumentStore.getState().dispatch({
      type: 'analysis.section.delete',
      version: 1,
      params: { id },
      meta: { source: 'ui', label: 'Delete Section Analysis' },
    });
    setMenu(null);
  };

  const deleteConstructions = (ids: string[]) => {
    if (!kernelAcceptsModelEdits() || ids.length === 0) return;
    const editingId = useConstructionPlaneStore.getState().editingId;
    if (editingId && ids.includes(editingId)) {
      useConstructionPlaneStore.getState().close();
    }
    const commands = ids.map((id) => ({
      type: 'feature.delete' as const,
      version: 1 as const,
      params: { id },
      meta: { source: 'ui' as const, label: 'Delete Construction Plane' },
    }));
    if (commands.length === 1) {
      useDocumentStore.getState().dispatch(commands[0]!);
    } else {
      useDocumentStore.getState().dispatchTransaction({
        label: `Delete ${commands.length} Planes`,
        commands,
      });
    }
    const remaining = featureIdsOf(useSelectionStore.getState().items).filter((fid) => !ids.includes(fid));
    useSelectionStore.getState().setFeatures(remaining);
    setMenu(null);
  };

  const docLengthUnit = useDocumentStore((s) => {
    const u = s.document.units?.length;
    return u === 'cm' || u === 'in' ? u : 'mm';
  });
  const setDocUnits = (length: 'mm' | 'cm' | 'in') => {
    if (length === docLengthUnit) return;
    useDocumentStore.getState().dispatch({
      type: 'doc.setUnits',
      version: 1,
      params: { length },
      meta: { source: 'ui', label: `Units: ${length}` },
    });
  };

  const canSwapSections = sketches.length > 0 && bodyList.length > 0;

  const beginSectionDrag = (
    section: 'sketches' | 'bodies',
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    if (!canSwapSections) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const draggingFirst = (section === 'bodies') === bodiesFirst;
    let started = false;
    let latestSwapReady = false;

    const cleanup = () => {
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) < 6) return;
        started = true;
        suppressSectionClickRef.current = true;
        try {
          captureEl.setPointerCapture(pointerId);
        } catch {
          // ignore
        }
      }
      const otherEl =
        section === 'bodies' ? sketchesSectionRef.current : bodiesSectionRef.current;
      const otherRect = otherEl?.getBoundingClientRect();
      latestSwapReady = otherRect
        ? shouldSwapBrowserSections({
            draggingFirst,
            pointerY: ev.clientY,
            otherRect,
          })
        : false;
      setSectionDrag({
        section,
        swapReady: latestSwapReady,
        x: ev.clientX,
        y: ev.clientY,
      });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      setSectionDrag(null);
      if (started) {
        if (latestSwapReady) {
          setBodiesFirst((prev) => !prev);
        }
        window.setTimeout(() => {
          suppressSectionClickRef.current = false;
        }, 0);
      }
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      setSectionDrag(null);
      if (started) {
        window.setTimeout(() => {
          suppressSectionClickRef.current = false;
        }, 0);
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        cleanup();
        setSectionDrag(null);
        suppressSectionClickRef.current = false;
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  return (
    <aside
      ref={browserAsideRef}
      aria-label={t('browser.title')}
      onPointerDownCapture={raiseBrowser}
      style={{
        ...panel,
        zIndex: surfaceZ,
        top: `var(--gcad-toolbar-bottom, ${chrome.phone ? 110 : chrome.browserTop}px)`,
        left: 3 + drawerBump,
        transition: 'left 160ms ease, top 160ms ease',
      }}
    >
      <style>{`
        .gcad-browser-scroll button,
        .gcad-browser-scroll input,
        .gcad-browser-scroll select {
          pointer-events: auto;
        }
      `}</style>
      <div
        className="gcad-chrome-scroll gcad-browser-scroll"
        data-chrome-scroll="browser"
        onScroll={(e) => {
          const el = e.currentTarget as HTMLDivElement & { __scrollTimer?: number };
          el.dataset.scrolling = 'true';
          if (el.__scrollTimer) window.clearTimeout(el.__scrollTimer);
          el.__scrollTimer = window.setTimeout(() => {
            delete el.dataset.scrolling;
          }, 900);
        }}
        style={{
          ...browserScroll,
          // 100dvh is a definite length, so the cap holds even though the panel's height is the list.
          maxHeight: `calc(100dvh - var(--gcad-toolbar-bottom, ${chrome.phone ? 110 : chrome.browserTop}px) - ${TIMELINE_HEIGHT_PX + 8}px - env(safe-area-inset-bottom, 0px))`,
        }}
      >
      <div style={browserScrollInner}>
      <section style={group}>
        <div
          style={headerRow}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu({ kind: 'section', section: 'settings', x: e.clientX, y: e.clientY });
          }}
        >
          <button
            type="button"
            style={header}
            aria-expanded={open.settings}
            onClick={() => setOpen((s) => ({ ...s, settings: !s.settings }))}
          >
            {open.settings ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {t('browser.designSettings')}
          </button>
          <button
            type="button"
            aria-label={t('browser.undo')}
            disabled={waiting || !canUndo}
            title={waiting ? t('chrA.waitingForModel') : t('chrA.browser.undoTitle')}
            onClick={() => {
              setHistoryMenu(null);
              if (useTextSession.getState().active) void stepTextUndo();
              else undo();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (waiting || (!canUndo && !canRedo)) return;
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu(null);
              setHistoryMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            style={historyBtn(!waiting && canUndo)}
          >
            <Undo2 size={12} />
          </button>
          <button
            type="button"
            aria-label={t('browser.redo')}
            disabled={waiting || !canRedo}
            title={waiting ? t('chrA.waitingForModel') : t('chrA.browser.redoTitle')}
            onClick={() => {
              setHistoryMenu(null);
              redo();
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (waiting || (!canUndo && !canRedo)) return;
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu(null);
              setHistoryMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            style={historyBtn(!waiting && canRedo)}
          >
            <Redo2 size={12} />
          </button>
          <button
            type="button"
            aria-label={t('chrA.browser.historyAria')}
            aria-haspopup="menu"
            aria-expanded={historyMenu !== null}
            disabled={waiting || (!canUndo && !canRedo)}
            title={waiting ? t('chrA.waitingForModel') : t('chrA.browser.historyTitle')}
            onClick={(e) => {
              if (historyMenu) {
                setHistoryMenu(null);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu(null);
              setHistoryMenu({ x: rect.left - 42, y: rect.bottom + 4 });
            }}
            style={{
              ...historyBtn(!waiting && (canUndo || canRedo)),
              width: 15,
            }}
          >
            <ChevronDown size={10} />
          </button>
        </div>
        {open.settings && (
          <>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                marginLeft: 14,
                padding: '2px 6px',
                borderRadius: 5,
                background: cssVar('chrome-inset'),
                fontSize: 11,
                color: cssVar('text-muted'),
                width: 'max-content',
                pointerEvents: 'auto',
              }}
            >
              <span>{t('browser.units')}</span>
              <div style={{ display: 'inline-flex', gap: 2 }}>
                {(['mm', 'cm', 'in'] as const).map((unit) => {
                  const active = docLengthUnit === unit;
                  return (
                    <button
                      key={unit}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDocUnits(unit)}
                      style={{
                        border: `1px solid ${active ? cssVar('accent') : cssVar('border')}`,
                        background: active ? cssVar('accent-soft') : 'transparent',
                        color: active ? cssVar('accent') : cssVar('text-muted'),
                        borderRadius: 4,
                        padding: '1px 5px',
                        fontSize: 10.5,
                        fontWeight: active ? 600 : 500,
                        lineHeight: '15px',
                        cursor: 'pointer',
                      }}
                    >
                      {unit}
                    </button>
                  );
                })}
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 3,
                padding: '2px 0 2px 14px',
                fontSize: 11,
                color: cssVar('text-muted'),
              }}
            >
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: cssVar('chrome-inset'),
                  borderRadius: 5,
                  padding: '2px 6px',
                  width: 'max-content',
                  pointerEvents: 'auto',
                }}
              >
                <span style={{ whiteSpace: 'nowrap' }}>{t('browser.printProfiles')}</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <button
                    type="button"
                    title={t('chrA.browser.managePrintersTitle')}
                    aria-label={t('chrA.browser.managePrintProfiles')}
                    onClick={() => usePrintProfileStore.getState().openPage()}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 18,
                      height: 18,
                      border: `1px solid ${cssVar('border')}`,
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      borderRadius: 4,
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    <SlidersHorizontal size={10} />
                  </button>
                  <button
                    type="button"
                    title={t('chrA.browser.addPrintProfileTitle')}
                    aria-label={t('chrA.browser.addPrintProfile')}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setPrintProfileQuickAdd({ x: rect.left, y: rect.bottom + 4 });
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 18,
                      height: 18,
                      border: `1px solid ${cssVar('border')}`,
                      background: 'transparent',
                      color: cssVar('text'),
                      borderRadius: 4,
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    <Plus size={11} />
                  </button>
                </div>
              </div>
              {(document.printProfiles ?? []).map((dp) => {
                const effNozzle = effectiveNozzleMm(dp);
                const effLayer = effectiveLayerHeightMm(dp);
                const isDefault = Boolean(dp.isDefault) || (document.printProfiles?.length ?? 0) === 1;
                const isProfileExpanded = expandedPrintProfiles[dp.id] ?? true;
                return (
                  <div
                    key={dp.id}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setMenu({
                        kind: 'printProfile',
                        id: dp.id,
                        label: documentProfileLabel(dp),
                        isDefault,
                        x: e.clientX,
                        y: e.clientY,
                      });
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 2,
                      paddingLeft: 2,
                      maxWidth: 155,
                    }}
                  >
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        maxWidth: '100%',
                        padding: '2px 6px',
                        borderRadius: 5,
                        background: cssVar('chrome-inset'),
                        width: 'max-content',
                        pointerEvents: 'auto',
                      }}
                    >
                      <button
                        type="button"
                        aria-expanded={isProfileExpanded}
                        onClick={() =>
                          setExpandedPrintProfiles((prev) => ({
                            ...prev,
                            [dp.id]: !isProfileExpanded,
                          }))
                        }
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          minWidth: 0,
                          border: 'none',
                          background: 'transparent',
                          padding: 0,
                          cursor: 'pointer',
                          textAlign: 'left',
                          color: cssVar('text'),
                        }}
                      >
                        {isProfileExpanded ? (
                          <ChevronDown size={10} color={cssVar('text-muted')} style={{ flex: 'none' }} />
                        ) : (
                          <ChevronRight size={10} color={cssVar('text-muted')} style={{ flex: 'none' }} />
                        )}
                        <span
                          title={t('chrA.browser.rightClickEditRemove', { label: documentProfileLabel(dp) })}
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontSize: 10.5,
                            fontWeight: 500,
                            color: cssVar('text'),
                          }}
                        >
                          {dp.printer.name}
                        </span>
                        {(document.printProfiles?.length ?? 0) >= 2 && isDefault ? (
                          <span
                            title={t('chrA.browser.defaultPrintProfile')}
                            style={{ display: 'inline-flex', alignItems: 'center', flex: 'none', color: cssVar('accent') }}
                          >
                            <Star size={9.5} fill="currentColor" />
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        title={t('chrA.browser.editPrintProfile')}
                        aria-label={t('chrA.browser.editItem', { name: documentProfileLabel(dp) })}
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setPrintProfileQuickAdd({
                            x: rect.right + 6,
                            y: rect.top,
                            editProfile: dp,
                          });
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 15,
                          height: 15,
                          border: 'none',
                          background: 'transparent',
                          color: cssVar('text-muted'),
                          padding: 0,
                          cursor: 'pointer',
                          flex: 'none',
                        }}
                      >
                        <Pencil size={9.5} />
                      </button>
                    </div>
                    {isProfileExpanded ? (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, paddingLeft: 13 }}>
                        {profileMaterials(dp).map((mat, matIdx) => (
                          <span
                            key={`${dp.id}_${mat.id}_${matIdx}`}
                            title={
                              profileMaterials(dp).length > 1
                                ? matIdx === 0
                                  ? t('chrA.browser.materialDefaultMultiTitle', { name: mat.name })
                                  : t('chrA.browser.materialMultiTitle', { name: mat.name })
                                : t('chrA.browser.materialSingleTitle', { name: mat.name })
                            }
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              const ppStore = usePrintProfileStore.getState();
                              const found =
                                ppStore.materials.find((m) => m.id === mat.id) ??
                                ppStore.materials.find((m) => m.name === mat.name && m.color === mat.color) ??
                                ppStore.materials.find((m) => m.name === mat.name);
                              if (found) ppStore.selectMaterial(found.id);
                              ppStore.openPage('materials');
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setMenu({
                                kind: 'printProfile',
                                id: dp.id,
                                label: documentProfileLabel(dp),
                                isDefault,
                                materialIdx: matIdx,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              maxWidth: 145,
                              padding: '1px 6px',
                              borderRadius: 5,
                              background: cssVar('chrome-inset'),
                              fontSize: 10,
                              color: cssVar('text-muted'),
                              pointerEvents: 'auto',
                            }}
                          >
                            {mat.color ? (
                              <span
                                style={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: '50%',
                                  background: mat.color,
                                  border: '1px solid rgba(255,255,255,0.28)',
                                  flex: 'none',
                                }}
                              />
                            ) : null}
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {mat.name}
                            </span>
                            {profileMaterials(dp).length > 1 && matIdx === 0 ? (
                              <span
                                title={t('chrA.browser.defaultFilament')}
                                style={{ display: 'inline-flex', alignItems: 'center', flex: 'none', color: cssVar('accent') }}
                              >
                                <Star size={8.5} fill="currentColor" />
                              </span>
                            ) : null}
                          </span>
                        ))}
                        {dp.printer.type !== 'resin' ? (
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                            <select
                              aria-label={t('chrA.browser.nozzleSize')}
                              value={String(effNozzle)}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                if (val > 0) {
                                  const needsLayer = effLayer > val * 0.8 || effLayer < val * 0.15;
                                  useDocumentStore.getState().dispatch({
                                    type: 'doc.updatePrintProfile',
                                    version: 1,
                                    params: {
                                      id: dp.id,
                                      nozzleMm: val,
                                      ...(needsLayer ? { layerHeightMm: defaultLayerHeightForNozzle(val) } : {}),
                                    },
                                    meta: { source: 'ui', label: `Set nozzle ${val} mm` },
                                  });
                                }
                              }}
                              style={{
                                border: `1px solid ${cssVar('border')}`,
                                background: cssVar('chrome-inset'),
                                color: cssVar('text'),
                                borderRadius: 3,
                                fontSize: 9.5,
                                padding: '0 3px',
                                cursor: 'pointer',
                              }}
                            >
                              {Array.from(new Set([...COMMON_NOZZLE_SIZES_MM, effNozzle]))
                                .sort((a, b) => a - b)
                                .map((sz) => (
                                  <option
                                    key={sz}
                                    value={String(sz)}
                                    style={{ background: cssVar('surface-solid'), color: cssVar('text') }}
                                  >
                                    {sz} mm
                                  </option>
                                ))}
                            </select>
                            <select
                              aria-label={t('chrA.browser.layerHeight')}
                              value={String(effLayer)}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                if (val > 0) {
                                  useDocumentStore.getState().dispatch({
                                    type: 'doc.updatePrintProfile',
                                    version: 1,
                                    params: { id: dp.id, layerHeightMm: val },
                                    meta: { source: 'ui', label: `Set layer height ${val} mm` },
                                  });
                                }
                              }}
                              style={{
                                border: `1px solid ${cssVar('border')}`,
                                background: cssVar('chrome-inset'),
                                color: cssVar('text'),
                                borderRadius: 3,
                                fontSize: 9.5,
                                padding: '0 3px',
                                cursor: 'pointer',
                              }}
                            >
                              {Array.from(new Set([...layerHeightsForNozzle(effNozzle), effLayer]))
                                .sort((a, b) => a - b)
                                .map((lh) => (
                                  <option
                                    key={lh}
                                    value={String(lh)}
                                    style={{ background: cssVar('surface-solid'), color: cssVar('text') }}
                                  >
                                    {lh.toFixed(2)} lh
                                  </option>
                                ))}
                            </select>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
      {(sketches.length > 0 || bodyList.length > 0) && (
        <div
          data-browser-swappable-sections="true"
          data-bodies-first={bodiesFirst ? 'true' : 'false'}
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, width: '100%' }}
        >
          {sectionDrag?.swapReady && ((sectionDrag.section === 'bodies') !== bodiesFirst) && (
            <div style={{ width: '100%', order: 0 }}>
              <DropInsertionLine />
            </div>
          )}
      {sketches.length > 0 && (
        <section
          ref={sketchesSectionRef}
          data-browser-section="sketches"
          style={{
            ...group,
            order: bodiesFirst ? 2 : 1,
            opacity: sectionDrag?.section === 'sketches' ? 0.55 : 1,
          }}
        >
          <div
            style={headerRow}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ kind: 'section', section: 'sketches', x: e.clientX, y: e.clientY });
            }}
          >
            <button
              type="button"
              style={{
                ...header,
                touchAction: canSwapSections ? 'none' : undefined,
                cursor: canSwapSections
                  ? sectionDrag?.section === 'sketches'
                    ? 'grabbing'
                    : 'grab'
                  : 'pointer',
              }}
              title={
                canSwapSections
                  ? bodiesFirst
                    ? t('chrA.browser.dragAboveBodies')
                    : t('chrA.browser.dragBelowBodies')
                  : undefined
              }
              aria-expanded={open.sketches}
              onPointerDown={(e) => beginSectionDrag('sketches', e)}
              onClick={() => {
                if (suppressSectionClickRef.current) return;
                setOpen((s) => ({ ...s, sketches: !s.sketches }));
              }}
            >
              {open.sketches ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('browser.sketches')}
            </button>
            <GroupEye
              showLabel={t('chrA.browser.showAllSketches')}
              hideLabel={t('chrA.browser.hideAllSketches')}
              hidden={sketches.every((sketch) => sketch.visible === false)}
              onClick={() =>
                setFeaturesVisible(
                  sketches.map((sketch) => sketch.id),
                  sketches.every((sketch) => sketch.visible === false),
                )
              }
            />
          </div>
          {open.sketches &&
            sketches.map((sketch, sketchIdx) => {
              const feat = features.find((f) => f.id === sketch.id);
              const skRec = feat ? readSketch(feat) : null;
              const fullyConstrained = Boolean(solverReady && skRec && sketchIsFullyConstrained(skRec));
              const texts = skRec?.texts ?? [];
              const svgs = skRec?.svgs ?? [];
              const canvases = skRec?.canvases ?? [];
              const patterns = (skRec?.patterns ?? []).filter((pattern) => pattern.sourceIds.length > 0);
              const cornerRelations = skRec?.cornerRelations ?? [];
              const mirrors = skRec?.mirrors ?? [];
              const offsets = skRec?.offsets ?? [];
              const hasAssets =
                texts.length > 0 ||
                svgs.length > 0 ||
                canvases.length > 0 ||
                patterns.length > 0 ||
                cornerRelations.length > 0 ||
                mirrors.length > 0 ||
                offsets.length > 0;
              const isExpanded = expandedSketches[sketch.id] ?? true;

              const isSketchSelected = selectedFeatureIds.includes(sketch.id);
              const isSketchDragSource = dragSketchId === sketch.id;
              const dragSketchFromIdx = dragSketchId ? sketches.findIndex((s) => s.id === dragSketchId) : -1;
              const showSketchDropBefore =
                dropSketchGap === sketchIdx &&
                dragSketchFromIdx >= 0 &&
                dropSketchGap !== dragSketchFromIdx &&
                dropSketchGap !== dragSketchFromIdx + 1;
              const showSketchDropAfter =
                sketchIdx === sketches.length - 1 &&
                dropSketchGap === sketches.length &&
                dragSketchFromIdx >= 0 &&
                dropSketchGap !== dragSketchFromIdx + 1;
              return (
                <div key={sketch.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {showSketchDropBefore ? <DropInsertionLine /> : null}
                  <div
                    draggable={renamingSketchId !== sketch.id}
                    onDragStart={(e) => {
                      if (renamingSketchId === sketch.id) {
                        e.preventDefault();
                        return;
                      }
                      setDragSketchId(sketch.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', sketch.id);
                    }}
                    onDragOver={(e) => {
                      if (!dragSketchId) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      const rect = e.currentTarget.getBoundingClientRect();
                      const gap = e.clientY < rect.top + rect.height / 2 ? sketchIdx : sketchIdx + 1;
                      setDropSketchGap((prev) => (prev === gap ? prev : gap));
                    }}
                    onDrop={(e) => {
                      if (!dragSketchId) return;
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const gap = e.clientY < rect.top + rect.height / 2 ? sketchIdx : sketchIdx + 1;
                      reorderSketchToGap(dragSketchId, gap);
                      setDragSketchId(null);
                      setDropSketchGap(null);
                    }}
                    onDragEnd={() => {
                      setDragSketchId(null);
                      setDropSketchGap(null);
                    }}
                    style={{
                      ...chip(isSketchSelected, sketch.visible === false),
                      ...(isSketchDragSource ? { opacity: 0.45 } : {}),
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!selectedFeatureIds.includes(sketch.id)) {
                        select(sketch.id);
                        sketchAnchorRef.current = sketch.id;
                      }
                      setMenu({ kind: 'sketch', id: sketch.id, name: sketch.name, x: e.clientX, y: e.clientY });
                    }}
                  >
                    {hasAssets ? (
                      <button
                        type="button"
                        aria-label={isExpanded ? t('chrA.browser.collapseItem', { name: sketch.name }) : t('chrA.browser.expandItem', { name: sketch.name })}
                        title={isExpanded ? t('chrA.browser.collapseAssets') : t('chrA.browser.expandAssets')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedSketches((prev) => ({ ...prev, [sketch.id]: !isExpanded }));
                        }}
                        style={{ ...eye, width: 16 }}
                      >
                        {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label={sketch.visible === false ? t('chrA.browser.showItem', { name: sketch.name }) : t('chrA.browser.hideItem', { name: sketch.name })}
                      title={sketch.visible === false ? t('chrA.browser.show') : t('chrA.browser.hide')}
                      onClick={() => setFeatureVisible(sketch.id, sketch.visible === false)}
                      style={eye}
                    >
                      {sketch.visible === false ? <EyeOff size={12} /> : <Eye size={12} />}
                    </button>
                    {renamingSketchId === sketch.id ? (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, paddingRight: 4 }}>
                        <SketchMark size={13} />
                        <input
                          ref={renameInputRef}
                          type="text"
                          aria-label={t('chrA.browser.renameItem', { name: sketch.name })}
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitSketchRename();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              cancelSketchRename();
                            }
                          }}
                          onBlur={() => commitSketchRename()}
                          style={renameInputStyle}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-label={fullyConstrained ? t('chrA.browser.fullyConstrainedAria', { name: tDefaultName(sketch.name) }) : tDefaultName(sketch.name)}
                        title={fullyConstrained ? t('chrA.browser.fullyConstrainedTitle', { name: tDefaultName(sketch.name) }) : tDefaultName(sketch.name)}
                        data-fully-constrained={fullyConstrained ? 'true' : 'false'}
                        onClick={(event) => {
                          if (event.shiftKey) {
                            const range = rangeIdsBetween(
                              sketches.map((s) => s.id),
                              sketchAnchorRef.current,
                              sketch.id,
                            );
                            setFeatures(range, event.ctrlKey || event.metaKey);
                          } else if (event.ctrlKey || event.metaKey) {
                            clickFeature(sketch.id, true);
                            sketchAnchorRef.current = sketch.id;
                          } else {
                            select(sketch.id);
                            sketchAnchorRef.current = sketch.id;
                          }
                        }}
                        onDoubleClick={() => {
                          if (!kernelAcceptsModelEdits()) return;
                          select(sketch.id);
                          sketchAnchorRef.current = sketch.id;
                          openSketch(sketch.id, true);
                        }}
                        onMouseEnter={() => hover(sketch.id)}
                        onMouseLeave={() => hover(null)}
                        style={nameBtn(isSketchSelected)}
                      >
                        <SketchMark size={13} />
                        <span style={label}>{tDefaultName(sketch.name)}</span>
                        {fullyConstrained ? (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: 16,
                              height: 16,
                              borderRadius: 4,
                              background: cssVar('accent-soft'),
                              border: `1px solid ${cssVar('accent-border')}`,
                              color: cssVar('accent'),
                              flex: 'none',
                            }}
                            title={t('chrA.browser.fullyConstrained')}
                            aria-label={t('chrA.browser.fullyConstrained')}
                            data-testid="sketch-fully-constrained"
                          >
                            <Lock size={10} strokeWidth={2.2} aria-hidden="true" />
                          </span>
                        ) : null}
                      </button>
                    )}
                  </div>

                  {hasAssets && isExpanded ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {texts.map((textItem) => {
                        const displayText = textItem.content.replace(/\s+/g, ' ').trim() || t('chrA.browser.textFallback');
                        const textSelected = curvesOf(selectionItems).some(
                          (item) => item.kind === 'line' && item.sketchId === sketch.id && item.lineId === textItem.id,
                        );
                        return (
                          <div
                            key={textItem.id}
                            style={{
                              ...chip(textSelected, sketch.visible === false),
                              marginLeft: 19,
                              maxWidth: 168,
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              useSelectionStore
                                .getState()
                                .clickCurve({ kind: 'line', sketchId: sketch.id, lineId: textItem.id }, false);
                              setMenu({
                                kind: 'sketchText',
                                sketchId: sketch.id,
                                text: textItem,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }}
                          >
                            <button
                              type="button"
                              aria-label={t('chrA.browser.textAria', { text: displayText })}
                              title={t('chrA.browser.textTitle', { text: displayText })}
                              onClick={() => {
                                useSelectionStore
                                  .getState()
                                  .clickCurve({ kind: 'line', sketchId: sketch.id, lineId: textItem.id }, false);
                              }}
                              onDoubleClick={() => {
                                if (!kernelAcceptsModelEdits()) return;
                                openSketch(sketch.id, true);
                                useTextSession.getState().selectText(sketch.id, textItem);
                              }}
                              onMouseEnter={() => {
                                useSelectionStore
                                  .getState()
                                  .hoverCurve({ kind: 'line', sketchId: sketch.id, lineId: textItem.id });
                              }}
                              onMouseLeave={() => {
                                useSelectionStore.getState().hoverCurve(null);
                              }}
                              style={{ ...nameBtn(textSelected), paddingLeft: 6, maxWidth: 164, overflow: 'hidden' }}
                            >
                              <Type size={12} color={cssVar('accent')} style={{ flex: 'none' }} />
                              <span
                                style={{
                                  ...label,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  maxWidth: 132,
                                }}
                              >
                                {displayText}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                      {svgs.map((svgGroup) => {
                        const svgSelected =
                          selectedSvgGroup?.sketchId === sketch.id &&
                          selectedSvgGroup?.groupId === svgGroup.id;
                        return (
                        <div
                          key={svgGroup.id}
                          style={{
                            ...chip(svgSelected, sketch.visible === false),
                            marginLeft: 19,
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            useSelectionStore
                              .getState()
                              .selectSvgGroup({ sketchId: sketch.id, groupId: svgGroup.id }, svgGroup.lineIds);
                            setMenu({
                              kind: 'svgGroup',
                              sketchId: sketch.id,
                              group: svgGroup,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }}
                        >
                          <button
                            type="button"
                            aria-label={svgGroup.name}
                            title={t('chrA.browser.svgTitle', { name: svgGroup.name, count: svgGroup.lineIds.length })}
                            onClick={() => {
                              const cal = useCalibrateStore.getState();
                              if (cal.active && !cal.target) {
                                cal.setTarget({
                                  kind: 'svgGroup',
                                  sketchId: sketch.id,
                                  groupId: svgGroup.id,
                                  label: svgGroup.name,
                                });
                              }
                              useSelectionStore
                                .getState()
                                .selectSvgGroup({ sketchId: sketch.id, groupId: svgGroup.id }, svgGroup.lineIds);
                            }}
                            onDoubleClick={() => {
                              if (!kernelAcceptsModelEdits()) return;
                              useSelectionStore
                                .getState()
                                .selectSvgGroup({ sketchId: sketch.id, groupId: svgGroup.id }, svgGroup.lineIds);
                              useAssetPlaceStore.getState().editExistingSvgGroup(sketch.id, svgGroup);
                            }}
                            onMouseEnter={() => {
                              useSelectionStore
                                .getState()
                                .hoverSvgGroup({ sketchId: sketch.id, groupId: svgGroup.id });
                              hover(sketch.id);
                            }}
                            onMouseLeave={() => {
                              useSelectionStore.getState().hoverSvgGroup(null);
                              hover(null);
                            }}
                            style={{ ...nameBtn(svgSelected), paddingLeft: 6 }}
                          >
                            <FileCode2 size={12} color={cssVar('accent')} style={{ flex: 'none' }} />
                            <span style={label}>{svgGroup.name}</span>
                          </button>
                        </div>
                        );
                      })}
                      {patterns.map((pattern) => {
                        const title = patternDisplayTitle(
                          pattern.kind,
                          patternKindIndex(patterns, pattern.id),
                        );
                        const members = skRec ? patternMemberIds(skRec, pattern) : [];
                        const selectedCurves = curvesOf(selectionItems).flatMap((item) =>
                          item.kind === 'line' && item.sketchId === sketch.id ? [item.lineId] : [],
                        );
                        const patternSelected =
                          members.length > 0 &&
                          selectedCurves.length === members.length &&
                          members.every((id) => selectedCurves.includes(id));
                        return (
                        <PatternBrowserRow
                          key={pattern.id}
                          title={title}
                          kind={pattern.kind}
                          selected={patternSelected}
                          hidden={sketch.visible === false}
                          onSelect={() => {
                            if (skRec) selectPatternGeometry(skRec, pattern);
                          }}
                          onEdit={() => {
                            if (!kernelAcceptsModelEdits()) return;
                            if (pattern.kind === 'path') {
                              useSketchPatternPathStore.getState().edit(sketch.id, pattern);
                            } else {
                              useSketchStore.getState().editPattern(sketch.id, pattern.id);
                            }
                          }}
                          onMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            select(sketch.id);
                            setMenu({
                              kind: 'pattern',
                              sketchId: sketch.id,
                              pattern,
                              title,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }}
                        />
                        );
                      })}
                      {cornerRelations.map((relation) => {
                        const title = cornerDisplayTitle(
                          relation.kind,
                          cornerKindIndex(cornerRelations, relation.id),
                        );
                        const members = skRec ? cornerMemberIds(skRec, relation) : [];
                        const selectedCurves = curvesOf(selectionItems).flatMap((item) =>
                          item.kind === 'line' && item.sketchId === sketch.id ? [item.lineId] : [],
                        );
                        const cornerSelected =
                          members.length > 0 &&
                          selectedCurves.length === members.length &&
                          members.every((id) => selectedCurves.includes(id));
                        return (
                          <PatternBrowserRow
                            key={relation.id}
                            title={title}
                            kind={relation.kind}
                            selected={cornerSelected}
                            hidden={sketch.visible === false}
                            onSelect={() => {
                              if (skRec) selectCornerGeometry(skRec, relation);
                            }}
                            onEdit={() => {
                              if (!kernelAcceptsModelEdits()) return;
                              useSketchStore.getState().editCorner(sketch.id, relation.id);
                            }}
                            onMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              select(sketch.id);
                              setMenu({
                                kind: 'corner',
                                sketchId: sketch.id,
                                relation,
                                title,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }}
                          />
                        );
                      })}
                      {mirrors.map((relation) => {
                        const title = mirrorDisplayTitle(mirrorIndex(mirrors, relation.id));
                        const members = skRec ? mirrorMemberIds(skRec, relation) : [];
                        const selectedCurves = curvesOf(selectionItems).flatMap((item) =>
                          item.kind === 'line' && item.sketchId === sketch.id ? [item.lineId] : [],
                        );
                        const mirrorSelected =
                          members.length > 0 &&
                          selectedCurves.length === members.length &&
                          members.every((id) => selectedCurves.includes(id));
                        return (
                          <PatternBrowserRow
                            key={relation.id}
                            title={title}
                            kind="mirror"
                            selected={mirrorSelected}
                            hidden={sketch.visible === false}
                            onSelect={() => {
                              if (skRec) selectMirrorGeometry(skRec, relation);
                            }}
                            onEdit={() => {
                              if (!kernelAcceptsModelEdits()) return;
                              useSketchStore.getState().editMirror(sketch.id, relation.id);
                            }}
                            onMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              select(sketch.id);
                              setMenu({
                                kind: 'mirror',
                                sketchId: sketch.id,
                                relation,
                                title,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }}
                          />
                        );
                      })}
                      {offsets.map((relation, index) => {
                        const title = offsetDisplayTitle(index);
                        const members = skRec ? offsetMemberIds(skRec, relation) : [];
                        const selectedCurves = curvesOf(selectionItems).flatMap((item) =>
                          item.kind === 'line' && item.sketchId === sketch.id ? [item.lineId] : [],
                        );
                        const offsetSelected =
                          members.length > 0 &&
                          selectedCurves.length === members.length &&
                          members.every((id) => selectedCurves.includes(id));
                        return (
                          <PatternBrowserRow
                            key={relation.id}
                            title={title}
                            kind="offset"
                            selected={offsetSelected}
                            hidden={sketch.visible === false}
                            onSelect={() => {
                              if (skRec) selectOffsetGeometry(skRec, relation);
                            }}
                            onEdit={() => {
                              if (!kernelAcceptsModelEdits()) return;
                              useSketchStore.getState().editOffset(sketch.id, relation.id);
                            }}
                            onHover={() => useSketchStore.getState().setHoveredOffsetId(relation.id)}
                            onLeave={() => {
                              if (useSketchStore.getState().hoveredOffsetId === relation.id) {
                                useSketchStore.getState().setHoveredOffsetId(null);
                              }
                            }}
                            onMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              select(sketch.id);
                              setMenu({
                                kind: 'offset',
                                sketchId: sketch.id,
                                relation,
                                title,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }}
                          />
                        );
                      })}
                      {canvases.map((canvas) => {
                        const canvasSelected =
                          selectedCanvas?.sketchId === sketch.id &&
                          selectedCanvas?.canvasId === canvas.id;
                        return (
                        <div
                          key={canvas.id}
                          style={{
                            ...chip(canvasSelected, sketch.visible === false),
                            marginLeft: 19,
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            useSelectionStore
                              .getState()
                              .selectCanvas({ sketchId: sketch.id, canvasId: canvas.id });
                            setMenu({
                              kind: 'canvas',
                              sketchId: sketch.id,
                              canvas,
                              x: e.clientX,
                              y: e.clientY,
                            });
                          }}
                        >
                          <button
                            type="button"
                            aria-label={canvas.name}
                            title={t('chrA.browser.imageTitle', { name: canvas.name })}
                            onClick={() => {
                              const cal = useCalibrateStore.getState();
                              if (cal.active && !cal.target) {
                                cal.setTarget({
                                  kind: 'canvas',
                                  sketchId: sketch.id,
                                  canvasId: canvas.id,
                                  label: canvas.name,
                                });
                              }
                              useSelectionStore
                                .getState()
                                .selectCanvas({ sketchId: sketch.id, canvasId: canvas.id });
                            }}
                            onDoubleClick={() => {
                              if (!kernelAcceptsModelEdits()) return;
                              useSelectionStore
                                .getState()
                                .selectCanvas({ sketchId: sketch.id, canvasId: canvas.id });
                              useAssetPlaceStore.getState().editExistingCanvas(sketch.id, canvas);
                            }}
                            onMouseEnter={() => {
                              useSelectionStore
                                .getState()
                                .hoverCanvas({ sketchId: sketch.id, canvasId: canvas.id });
                              hover(sketch.id);
                            }}
                            onMouseLeave={() => {
                              useSelectionStore.getState().hoverCanvas(null);
                              hover(null);
                            }}
                            style={{ ...nameBtn(canvasSelected), paddingLeft: 6 }}
                          >
                            <ImageIcon size={12} color={cssVar('accent')} style={{ flex: 'none' }} />
                            <span style={label}>{canvas.name}</span>
                          </button>
                        </div>
                        );
                      })}
                    </div>
                  ) : null}
                  {showSketchDropAfter ? <DropInsertionLine /> : null}
                </div>
              );
            })}
        </section>
      )}
      {bodyList.length > 0 && (
        <section
          ref={bodiesSectionRef}
          data-browser-section="bodies"
          style={{
            ...group,
            order: bodiesFirst ? 1 : 2,
            opacity: sectionDrag?.section === 'bodies' ? 0.55 : 1,
          }}
        >
          <div
            style={headerRow}
            onDragOver={(e) => {
              if (!dragBodyId || (document.printProfiles?.length ?? 0) === 0) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDropPrinterGroupId(NO_PRINT_PROFILE_ID);
              setDropBodyTarget(null);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDropPrinterGroupId((cur) => (cur === NO_PRINT_PROFILE_ID ? null : cur));
              }
            }}
            onDrop={(e) => {
              if (!dragBodyId || (document.printProfiles?.length ?? 0) === 0) return;
              e.preventDefault();
              useDocumentStore.getState().dispatch({
                type: 'body.setPrintProfile',
                version: 1,
                params: { bodyIds: [dragBodyId], printProfileId: NO_PRINT_PROFILE_ID },
                meta: { source: 'ui', label: 'Mark Body as Not 3D Printed' },
              });
              setDragBodyId(null);
              setDropBodyTarget(null);
              setDropPrinterGroupId(null);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ kind: 'section', section: 'bodies', x: e.clientX, y: e.clientY });
            }}
          >
            <button
              type="button"
              style={{
                ...header,
                touchAction: canSwapSections ? 'none' : undefined,
                cursor: canSwapSections
                  ? sectionDrag?.section === 'bodies'
                    ? 'grabbing'
                    : 'grab'
                  : 'pointer',
                ...(dragBodyId && dropPrinterGroupId === NO_PRINT_PROFILE_ID
                  ? {
                      color: cssVar('accent'),
                      boxShadow: `inset 0 0 0 1px ${cssVar('accent')}`,
                    }
                  : {}),
              }}
              title={
                canSwapSections
                  ? bodiesFirst
                    ? t('chrA.browser.dragBelowSketches')
                    : t('chrA.browser.dragAboveSketches')
                  : undefined
              }
              aria-expanded={open.bodies}
              onPointerDown={(e) => beginSectionDrag('bodies', e)}
              onClick={() => {
                if (suppressSectionClickRef.current) return;
                setOpen((s) => ({ ...s, bodies: !s.bodies }));
              }}
            >
              {open.bodies ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('browser.bodies')}
            </button>
            <GroupEye
              showLabel={t('chrA.browser.showAllBodies')}
              hideLabel={t('chrA.browser.hideAllBodies')}
              hidden={bodyList.every((body) => !body.visible)}
              onClick={() =>
                setBodiesVisible(
                  bodyList.map((body) => body.id),
                  bodyList.every((body) => !body.visible),
                )
              }
            />
            {appearanceAssignments.length > 0 ? (
              <button
                type="button"
                aria-label={appearanceHideAll ? t('chrA.browser.showAllAppearances') : t('chrA.browser.hideAllAppearances')}
                title={appearanceHideAll ? t('chrA.browser.showAllAppearances') : t('chrA.browser.hideAllAppearances')}
                onClick={toggleHideAllAppearances}
                style={{
                  ...eye,
                  width: 20,
                  padding: 0,
                  borderRadius: 5,
                  background: cssVar('chrome-inset'),
                  position: 'relative',
                  color: appearanceHideAll ? cssVar('accent') : cssVar('text-muted'),
                }}
              >
                <Palette size={12} />
                {appearanceHideAll ? (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 14 14"
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      margin: 'auto',
                      pointerEvents: 'none',
                    }}
                  >
                    <line
                      x1="1.5"
                      y1="12.5"
                      x2="12.5"
                      y2="1.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                    />
                  </svg>
                ) : null}
              </button>
            ) : null}
          </div>
          {open.bodies &&
            (() => {
              const docProfiles = document.printProfiles ?? [];
              const renderBodyRow = (
                body: BrowserBodyRow,
                bodyIdx: number,
                indentPx = 0,
                groupProfileId?: string,
              ) => {
                const isCombineTarget = combineActive && combineTargets.includes(body.id);
              const isCombineTool = combineActive && combineTools.includes(body.id);
              const isPluginBodyPick =
                pluginToolActive &&
                (pluginToolPickMode?.kind === 'bodies' || pluginToolPickMode?.kind === 'body');
              const isPluginBodyTarget =
                pluginToolActive &&
                Object.values(pluginToolValues).some((v) => {
                  if (Array.isArray(v)) {
                    return v.some(
                      (item) =>
                        item &&
                        typeof item === 'object' &&
                        'bodyId' in item &&
                        !('faceName' in item) &&
                        (item as { bodyId: string }).bodyId === body.id,
                    );
                  }
                  if (v && typeof v === 'object' && 'bodyId' in v && !('faceName' in v)) {
                    return (v as { bodyId: string }).bodyId === body.id;
                  }
                  return false;
                });
              const isPatternBody =
                (patRectActive && patRectType === 'bodies' && patRectBodyIds.includes(body.id)) ||
                (patCircActive && patCircType === 'bodies' && patCircBodyIds.includes(body.id)) ||
                (patPathActive && patPathType === 'bodies' && patPathBodyIds.includes(body.id));
              const isPicked = combineActive
                ? (isCombineTarget || isCombineTool)
                : isPluginBodyPick || isPluginBodyTarget
                  ? isPluginBodyTarget
                  : (patRectActive && patRectType === 'bodies') ||
                      (patCircActive && patCircType === 'bodies') ||
                      (patPathActive && patPathType === 'bodies')
                    ? isPatternBody
                    : selectedBodyIds.includes(body.id) ||
                      pickedFaceBodyId === body.id ||
                      (moveActive && moveTarget === 'body' && moveBodyIds.includes(body.id));
              const isWorkspaceBodyHovered =
                !isPicked &&
                (hoveredFaceBodyId === body.id ||
                  (combineActive && combineHoveredBodyId === body.id) ||
                  (pluginToolActive && pluginHoverBodyId === body.id) ||
                  (patRectActive &&
                    (patRectHoveredBodyId === body.id || patRectHoveredFace?.bodyId === body.id)) ||
                  (patCircActive &&
                    (patCircHoveredBodyId === body.id || patCircHoveredFace?.bodyId === body.id)) ||
                  (patPathActive &&
                    (patPathHoveredBodyId === body.id || patPathHoveredFace?.bodyId === body.id)) ||
                  (sectionActive && sectionHoveredFace?.bodyId === body.id) ||
                  (constructionActive && constructionHoveredFace?.bodyId === body.id));
              const isRenaming = renamingBodyId === body.id;
              const bodyAppearances = appearanceAssignments.filter((a) =>
                a.targetMode === 'body'
                  ? a.bodyIds.includes(body.id)
                  : a.faces.some((f) => f.bodyId === body.id),
              );
              const bodyTexts = solidTextFeatures.filter(
                (f) => String(f.params.bodyId ?? '') === body.id,
              );
              const hasBodyChildren = bodyAppearances.length > 0 || bodyTexts.length > 0;
              const isBodyExpanded = expandedBodies[body.id] ?? true;
              const isDragSource = dragBodyId === body.id;
              const showBodyDropBefore =
                Boolean(dragBodyId && dragBodyId !== body.id) &&
                dropBodyTarget?.bodyId === body.id &&
                !dropBodyTarget.after;
              const showBodyDropAfter =
                Boolean(dragBodyId && dragBodyId !== body.id) &&
                dropBodyTarget?.bodyId === body.id &&
                dropBodyTarget.after;
              return (
              <div
                key={body.id}
                onDragOver={(e) => {
                  if (!dragBodyId || dragBodyId === body.id) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  const rect = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY >= rect.top + rect.height / 2;
                  if (groupProfileId) setDropPrinterGroupId(groupProfileId);
                  setDropBodyTarget((prev) =>
                    prev && prev.bodyId === body.id && prev.after === after && prev.groupProfileId === groupProfileId
                      ? prev
                      : { bodyId: body.id, after, groupProfileId },
                  );
                }}
                onDrop={(e) => {
                  if (!dragBodyId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const after = e.clientY >= rect.top + rect.height / 2;
                  const gap = after ? bodyIdx + 1 : bodyIdx;
                  if (groupProfileId) {
                    const currentResolved = resolveBodyPrintProfile(document, dragBodyId)?.profile.id;
                    if (currentResolved !== groupProfileId) {
                      const targetDp = docProfiles.find((p) => p.id === groupProfileId);
                      useDocumentStore.getState().dispatch({
                        type: 'body.setPrintProfile',
                        version: 1,
                        params: { bodyIds: [dragBodyId], printProfileId: groupProfileId },
                        meta: { source: 'ui', label: `Assign ${targetDp?.printer.name ?? 'Print Profile'}` },
                      });
                    }
                  }
                  if (dragBodyId !== body.id) {
                    reorderBodyToGap(dragBodyId, gap);
                  }
                  setDragBodyId(null);
                  setDropBodyTarget(null);
                  setDropPrinterGroupId(null);
                }}
                style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
              >
              {showBodyDropBefore ? <DropInsertionLine /> : null}
              <div
                draggable={!isRenaming}
                onDragStart={(e) => {
                  if (isRenaming) {
                    e.preventDefault();
                    return;
                  }
                  setDragBodyId(body.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', body.id);
                }}
                onDragEnd={() => {
                  setDragBodyId(null);
                  setDropBodyTarget(null);
                  setDropPrinterGroupId(null);
                }}
                style={{
                  ...chip(isPicked || isRenaming, !body.visible),
                  ...(indentPx > 0 ? { marginLeft: 7 + indentPx } : {}),
                  ...(isDragSource ? { opacity: 0.45 } : {}),
                  ...(isWorkspaceBodyHovered
                    ? {
                        background: `linear-gradient(${cssVar('hover-fill')}, ${cssVar('hover-fill')}), ${cssVar('chrome-inset')}`,
                        boxShadow: `inset 0 0 0 1px ${cssVar('accent-border')}`,
                      }
                    : {}),
                  ...(isCombineTool ? { background: 'rgba(125, 211, 252, 0.16)', color: cssVar('palette-sketch') } : {}),
                }}
                onContextMenu={(e) => {
                  if (isRenaming) return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (!selectedBodyIds.includes(body.id)) {
                    setBodies([body.id]);
                    bodyAnchorRef.current = body.id;
                  }
                  setMenu({
                    kind: 'body',
                    id: body.id,
                    name: body.name,
                    visible: body.visible,
                    deletable: body.deletable,
                    x: e.clientX,
                    y: e.clientY,
                  });
                  setPrintProfileSubmenuOpen(false);
                }}
              >
                {hasBodyChildren ? (
                  <button
                    type="button"
                    aria-label={isBodyExpanded ? t('chrA.browser.collapseItem', { name: body.name }) : t('chrA.browser.expandItem', { name: body.name })}
                    title={isBodyExpanded ? t('chrA.browser.collapse') : t('chrA.browser.expand')}
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedBodies((prev) => ({ ...prev, [body.id]: !isBodyExpanded }));
                    }}
                    style={{ ...eye, width: 16 }}
                  >
                    {isBodyExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </button>
                ) : (
                  <span aria-hidden="true" style={{ width: 16, flex: 'none' }} />
                )}
                <button
                  type="button"
                  aria-label={body.visible ? t('chrA.browser.hideItem', { name: body.name }) : t('chrA.browser.showItem', { name: body.name })}
                  title={body.visible ? t('chrA.browser.hide') : t('chrA.browser.show')}
                  onClick={() => setBodyVisible(body.id, !body.visible)}
                  style={eye}
                >
                  {body.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                </button>
                {isRenaming ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, paddingRight: 4 }}>
                    <Box size={13} style={{ flex: 'none' }} />
                    <input
                      ref={renameInputRef}
                      type="text"
                      aria-label={t('chrA.browser.renameItem', { name: body.name })}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitBodyRename();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelBodyRename();
                        }
                      }}
                      onBlur={() => commitBodyRename()}
                      style={renameInputStyle}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label={tDefaultName(body.name)}
                    title={
                      combineActive || isPluginBodyPick
                        ? tDefaultName(body.name)
                        : t('chrA.browser.doubleClickRename', { name: tDefaultName(body.name) })
                    }
                    onClick={(event) => {
                      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
                      if (combineActive) combineToggleBodyPick(body.id);
                      else if (pluginToolActive && pluginToolPickMode?.kind === 'bodies') {
                        pluginToggleBody(pluginToolPickMode.inputId, bodyValueForSolidId(body.id));
                      } else if (pluginToolActive && pluginToolPickMode?.kind === 'body') {
                        pluginPickBody(pluginToolPickMode.inputId, bodyValueForSolidId(body.id));
                      } else if (patRectActive && patRectType === 'bodies') patRectToggleBodyPick(body.id);
                      else if (patCircActive && patCircType === 'bodies') patCircToggleBodyPick(body.id);
                      else if (patPathActive && patPathType === 'bodies') patPathToggleBodyPick(body.id);
                      else if (moveActive && moveTarget === 'body') {
                        const already = moveBodyIds.includes(body.id);
                        // Before a move starts, each new body joins the set.
                        toggleMoveBody(body.id, additive || (moveBodyIds.length > 0 && !already));
                      } else if (event.shiftKey) {
                        const range = rangeIdsBetween(
                          bodyList.map((b) => b.id),
                          bodyAnchorRef.current,
                          body.id,
                        );
                        setBodies(range, event.ctrlKey || event.metaKey);
                      } else {
                        clickBody(body.id, event.ctrlKey || event.metaKey);
                        bodyAnchorRef.current = body.id;
                      }
                    }}
                    onDoubleClick={() => {
                      if (
                        combineActive ||
                        isPluginBodyPick ||
                        (patRectActive && patRectType === 'bodies') ||
                        (patCircActive && patCircType === 'bodies') ||
                        (patPathActive && patPathType === 'bodies')
                      ) {
                        return;
                      }
                      startBodyRename(body.id, body.name);
                    }}
                    onMouseEnter={() => {
                      if (combineActive) combineSetHoveredBody(body.id);
                      else if (isPluginBodyPick) pluginSetHoverBodyId(body.id);
                      else if (patRectActive && patRectType === 'bodies') patRectSetHoveredBody(body.id);
                      else if (patCircActive && patCircType === 'bodies') patCircSetHoveredBody(body.id);
                      else if (patPathActive && patPathType === 'bodies') patPathSetHoveredBody(body.id);
                      else hover(body.id);
                    }}
                    onMouseLeave={() => {
                      if (combineActive) combineSetHoveredBody(null);
                      else if (isPluginBodyPick) pluginSetHoverBodyId(null);
                      else if (patRectActive && patRectType === 'bodies') patRectSetHoveredBody(null);
                      else if (patCircActive && patCircType === 'bodies') patCircSetHoveredBody(null);
                      else if (patPathActive && patPathType === 'bodies') patPathSetHoveredBody(null);
                      else hover(null);
                    }}
                    style={{
                      ...nameBtn(isPicked),
                      ...(isCombineTool ? { color: cssVar('palette-sketch') } : {}),
                    }}
                  >
                    <Box size={13} />
                    <span style={label}>{tDefaultName(body.name)}</span>
                    {(() => {
                      const s = solids.find((item) => item.bodyId === body.id);
                      return s && s.faces.length > 0 && s.faces.every((f) => f.isMeshFeature) ? (
                        <span style={roleBadgeStyle}>{t('chrA.browser.badgeMesh')}</span>
                      ) : null;
                    })()}
                    {isCombineTarget ? (
                      <span style={roleBadgeStyle}>{t('chrA.browser.badgeTarget')}</span>
                    ) : isCombineTool ? (
                      <span style={roleBadgeStyle}>{t('chrA.browser.badgeTool')}</span>
                    ) : isPluginBodyTarget ? (
                      <span style={roleBadgeStyle}>{t('chrA.browser.badgeSplit')}</span>
                    ) : isPatternBody ? (
                      <span style={roleBadgeStyle}>{t('chrA.browser.badgePattern')}</span>
                    ) : null}
                  </button>
                )}
                {!isRenaming && docProfiles.length > 0 && groupProfileId && groupProfileId !== NO_PRINT_PROFILE_ID ? (
                  <button
                    type="button"
                    aria-label={
                      document.bodies[body.id]?.printOrientation
                        ? t('chrA.browser.changePrintBottomAria', { name: body.name })
                        : t('chrA.browser.setPrintBottomAria', { name: body.name })
                    }
                    title={
                      document.bodies[body.id]?.printOrientation
                        ? t('chrA.browser.printBottomSetTitle')
                        : t('chrA.browser.setPrintBottom')
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      usePrintOrientationStore.getState().setBrowserHoveredBodyId(null);
                      usePrintOrientationStore.getState().open(body.id);
                    }}
                    onMouseEnter={() =>
                      usePrintOrientationStore.getState().setBrowserHoveredBodyId(body.id)
                    }
                    onMouseLeave={() =>
                      usePrintOrientationStore.getState().setBrowserHoveredBodyId(null)
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 16,
                      height: 16,
                      marginRight: 2,
                      border: 'none',
                      borderRadius: 4,
                      background: document.bodies[body.id]?.printOrientation
                        ? cssVar('accent-soft')
                        : 'transparent',
                      color: document.bodies[body.id]?.printOrientation
                        ? cssVar('accent')
                        : cssVar('text-muted'),
                      padding: 0,
                      cursor: 'pointer',
                      flex: 'none',
                    }}
                  >
                    <ArrowDownToLine size={11} />
                  </button>
                ) : null}
              </div>
              {isBodyExpanded ? (
                <>
                  {bodyTexts.map((feat) => {
                    const rawContent = String(
                      (feat.params.text as { content?: unknown } | undefined)?.content ?? '',
                    )
                      .replace(/\s+/g, ' ')
                      .trim();
                    const textLabel = rawContent
                      ? rawContent.length > 22
                        ? `${rawContent.slice(0, 22)}…`
                        : rawContent
                      : feat.name;
                    const isLit = editingSolidTextId === feat.id || selectedId === feat.id;
                    return (
                      <div
                        key={feat.id}
                        onMouseEnter={() => hover(feat.id)}
                        onMouseLeave={() => hover(null)}
                        style={{
                          ...chip(isLit, false),
                          marginLeft: 34 + indentPx,
                          height: 22,
                          padding: '0 7px 0 3px',
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          select(feat.id);
                          setMenu({
                            kind: 'solidText',
                            feature: feat,
                            label: textLabel,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                      >
                        <span aria-hidden="true" style={{ width: 16, flex: 'none' }} />
                        <button
                          type="button"
                          title={t('chrA.browser.selectOrEditTitle', { name: rawContent || feat.name })}
                          onClick={(e) => {
                            e.stopPropagation();
                            select(feat.id);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            useTextSession.getState().editSolidFeature(feat);
                          }}
                          style={{
                            ...nameBtn(isLit),
                            fontSize: 11,
                            padding: 0,
                            gap: 6,
                          }}
                        >
                          <Type size={11} style={{ flex: 'none', color: cssVar('accent') }} />
                          <span style={label}>{textLabel}</span>
                          {feat.params.representation === 'mesh' ? (
                            <span style={roleBadgeStyle}>{t('chrA.browser.badgeMesh')}</span>
                          ) : null}
                        </button>
                      </div>
                    );
                  })}
                  {bodyAppearances.map((appItem) => {
                    const appLabel = formatAppearanceAssignmentLabel(appItem, body.id);
                    const isEditingApp = appearanceActive && appearanceEditingGroupId === appItem.id;
                    const isBrowserSelected =
                      !appearanceActive && appearanceBrowserSelectedGroupId === appItem.id;
                    const isAppHovered = appearanceHoveredGroupId === appItem.id;
                    const isGroupHidden = appearanceHiddenGroupIds.includes(appItem.id);
                    const isVisuallyHidden = appearanceHideAll || isGroupHidden;
                    const isLit = isEditingApp || isBrowserSelected;
                    return (
                      <div
                        key={`${body.id}_${appItem.id}`}
                        data-browser-appearance-row="true"
                        onMouseEnter={() => setAppearanceHoveredGroupId(appItem.id)}
                        onMouseLeave={() => setAppearanceHoveredGroupId(null)}
                        style={{
                          ...chip(isLit, isVisuallyHidden && !isLit),
                          marginLeft: 34 + indentPx,
                          height: 22,
                          padding: '0 7px 0 3px',
                          ...(isAppHovered && !isLit
                            ? {
                                background: cssVar('hover-fill'),
                                boxShadow: `inset 0 0 0 1px ${cssVar('accent-border')}`,
                              }
                            : {}),
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const distinctBodies =
                            appItem.targetMode === 'body'
                              ? new Set(appItem.bodyIds).size
                              : new Set(appItem.faces.map((f) => f.bodyId)).size;
                          setMenu({
                            kind: 'appearance',
                            id: appItem.id,
                            bodyId: body.id,
                            bodyName: body.name,
                            isLinked: distinctBodies > 1,
                            label: appLabel,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                      >
                        <button
                          type="button"
                          aria-label={isGroupHidden ? t('chrA.browser.showItem', { name: appLabel }) : t('chrA.browser.hideItem', { name: appLabel })}
                          title={isGroupHidden ? t('chrA.browser.showItem', { name: appLabel }) : t('chrA.browser.hideItem', { name: appLabel })}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleAppearanceGroupHidden(appItem.id);
                          }}
                          style={{ ...eye, width: 16 }}
                        >
                          {isVisuallyHidden ? <EyeOff size={11} /> : <Eye size={11} />}
                        </button>
                        <button
                          type="button"
                          title={t('chrA.browser.highlightOrEditTitle', { label: appLabel })}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (appearanceActive) {
                              setAppearanceHoveredGroupId(null);
                              useAppearanceStore.getState().editGroup(appItem.id);
                            } else {
                              setAppearanceBrowserSelectedGroupId(
                                isBrowserSelected ? null : appItem.id,
                              );
                            }
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            useAppearanceStore.getState().editGroup(appItem.id);
                          }}
                          style={{
                            ...nameBtn(isLit),
                            fontSize: 11,
                            padding: 0,
                            gap: 6,
                          }}
                        >
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 3,
                              flex: 'none',
                              background: appItem.appearance.color,
                              border: `1px solid ${cssVar('border-strong')}`,
                            }}
                          />
                          <span style={label}>{appLabel}</span>
                        </button>
                      </div>
                    );
                  })}
                </>
              ) : null}
              {showBodyDropAfter ? <DropInsertionLine /> : null}
              </div>
              );
              };

              if (docProfiles.length === 0) {
                return bodyList.map((body, bodyIdx) => renderBodyRow(body, bodyIdx, 0));
              }

              const nonPrinted: { body: BrowserBodyRow; idx: number }[] = [];
              const grouped = new Map<string, { body: BrowserBodyRow; idx: number }[]>();
              for (const dp of docProfiles) grouped.set(dp.id, []);
              bodyList.forEach((body, idx) => {
                const resolved = resolveBodyPrintProfile(document, body.id);
                if (!resolved) {
                  nonPrinted.push({ body, idx });
                  return;
                }
                const groupId = resolved.profile.id;
                const list = grouped.get(groupId);
                if (list) list.push({ body, idx });
                else grouped.set(groupId, [{ body, idx }]);
              });

              return (
                <>
                  {nonPrinted.map(({ body, idx }) => renderBodyRow(body, idx, 0, NO_PRINT_PROFILE_ID))}
                  {dragBodyId && dropPrinterGroupId === NO_PRINT_PROFILE_ID && nonPrinted.length === 0 ? (
                    <div style={{ marginLeft: 7 }}>
                      <DropInsertionLine />
                    </div>
                  ) : null}
                  {docProfiles.map((dp) => {
                const items = grouped.get(dp.id) ?? [];
                const isGroupOpen = expandedPrinterBodyGroups[dp.id] ?? true;
                const isPrinterDropHot = Boolean(dragBodyId) && dropPrinterGroupId === dp.id;
                const showGroupBottomLine =
                  isPrinterDropHot &&
                  (!dropBodyTarget || dropBodyTarget.groupProfileId !== dp.id);
                return (
                  <div
                    key={`printer_grp_${dp.id}`}
                    onDragOver={(e) => {
                      if (!dragBodyId) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      setDropPrinterGroupId(dp.id);
                      if (items.length === 0) {
                        setDropBodyTarget(null);
                      } else {
                        const lastItem = items[items.length - 1]!;
                        if (lastItem.body.id !== dragBodyId) {
                          setDropBodyTarget({ bodyId: lastItem.body.id, after: true, groupProfileId: dp.id });
                        } else {
                          setDropBodyTarget(null);
                        }
                      }
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDropPrinterGroupId((cur) => (cur === dp.id ? null : cur));
                        setDropBodyTarget((cur) => (cur?.groupProfileId === dp.id ? null : cur));
                      }
                    }}
                    onDrop={(e) => {
                      if (!dragBodyId) return;
                      e.preventDefault();
                      useDocumentStore.getState().dispatch({
                        type: 'body.setPrintProfile',
                        version: 1,
                        params: { bodyIds: [dragBodyId], printProfileId: dp.id },
                        meta: { source: 'ui', label: `Assign ${dp.printer.name}` },
                      });
                      setDragBodyId(null);
                      setDropBodyTarget(null);
                      setDropPrinterGroupId(null);
                    }}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      paddingBottom: dragBodyId ? 6 : 0,
                      pointerEvents: dragBodyId ? 'auto' : 'none',
                    }}
                  >
                    <button
                      type="button"
                      aria-expanded={isGroupOpen}
                      onClick={() =>
                        setExpandedPrinterBodyGroups((prev) => ({
                          ...prev,
                          [dp.id]: !isGroupOpen,
                        }))
                      }
                      onDragOver={(e) => {
                        if (!dragBodyId) return;
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = 'move';
                        setDropPrinterGroupId(dp.id);
                        setDropBodyTarget(null);
                      }}
                      title={t('chrA.browser.dragBodyToAssign', { label: documentProfileLabel(dp) })}
                      style={{
                        ...chip(isPrinterDropHot, false),
                        marginLeft: 7,
                        height: 22,
                        padding: '0 7px 0 4px',
                        gap: 4,
                        border: 'none',
                        cursor: 'pointer',
                        color: isPrinterDropHot ? cssVar('accent') : cssVar('text-muted'),
                        ...(isPrinterDropHot
                          ? { boxShadow: `inset 0 0 0 1px ${cssVar('accent')}` }
                          : {}),
                      }}
                    >
                      {isGroupOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      <Printer size={11} style={{ flex: 'none' }} />
                      <span style={{ ...label, fontSize: 11, fontWeight: 600 }}>{dp.printer.name}</span>
                    </button>
                    {isGroupOpen
                      ? items.map(({ body, idx }) => renderBodyRow(body, idx, 10, dp.id))
                      : null}
                    {showGroupBottomLine ? (
                      <div style={{ marginLeft: 17 }}>
                        <DropInsertionLine />
                      </div>
                    ) : null}
                  </div>
                );
              })}
                </>
              );
            })()}
        </section>
      )}
          {sectionDrag?.swapReady && ((sectionDrag.section === 'bodies') === bodiesFirst) && (
            <div style={{ width: '100%', order: 3 }}>
              <DropInsertionLine />
            </div>
          )}
        </div>
      )}
      {constructionPlanes.length > 0 && (
        <section style={group}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              style={header}
              aria-expanded={open.construction}
              onClick={() => setOpen((s) => ({ ...s, construction: !s.construction }))}
            >
              {open.construction ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('browser.construction')}
            </button>
            <GroupEye
              showLabel={t('chrA.browser.showAllConstruction')}
              hideLabel={t('chrA.browser.hideAllConstruction')}
              hidden={constructionPlanes.every((plane) => plane.visible === false)}
              onClick={() =>
                setFeaturesVisible(
                  constructionPlanes.map((plane) => plane.id),
                  constructionPlanes.every((plane) => plane.visible === false),
                )
              }
            />
          </div>
          {open.construction &&
            constructionPlanes.map((plane) => {
              const isEditing = constructionActive && constructionEditingId === plane.id;
              const isSelected = selectedFeatureIds.includes(plane.id) || isEditing;
              const hidden = plane.visible === false;
              return (
                <div
                  key={plane.id}
                  style={chip(isSelected, hidden)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!selectedFeatureIds.includes(plane.id)) {
                      select(plane.id);
                      planeAnchorRef.current = plane.id;
                    }
                    setMenu({ kind: 'construction', feature: plane, x: e.clientX, y: e.clientY });
                  }}
                >
                  <button
                    type="button"
                    aria-label={hidden ? t('chrA.browser.showItem', { name: plane.name }) : t('chrA.browser.hideItem', { name: plane.name })}
                    title={hidden ? t('chrA.browser.show') : t('chrA.browser.hide')}
                    onClick={() => setFeatureVisible(plane.id, hidden)}
                    style={eye}
                  >
                    {hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    type="button"
                    aria-label={tDefaultName(plane.name)}
                    title={t('chrA.browser.doubleOrRightClickEdit', { name: tDefaultName(plane.name) })}
                    onClick={(event) => {
                      const pluginState = usePluginToolStore.getState();
                      const activePluginDef = pluginToolActive
                        ? getActivePluginDef(pluginState)
                        : null;
                      const multiPlaneInput = activePluginDef?.inputs.find(
                        (i) => i.type === 'plane' && i.multiple,
                      );
                      const pluginCanPickPlane =
                        pluginToolActive &&
                        (pluginToolPickMode?.kind === 'plane' ||
                          (pluginToolPickMode === null && Boolean(multiPlaneInput)));
                      if (pluginCanPickPlane) {
                        const datum = useDocumentStore.getState().document.datums[plane.id];
                        if (datum) {
                          const n = datum.direction;
                          const refUp: [number, number, number] = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
                          const x0 = refUp[1] * n[2] - refUp[2] * n[1];
                          const x1 = refUp[2] * n[0] - refUp[0] * n[2];
                          const x2 = refUp[0] * n[1] - refUp[1] * n[0];
                          const xL = Math.hypot(x0, x1, x2) || 1;
                          const x: [number, number, number] = [x0 / xL, x1 / xL, x2 / xL];
                          const y: [number, number, number] = [
                            n[1] * x[2] - n[2] * x[1],
                            n[2] * x[0] - n[0] * x[2],
                            n[0] * x[1] - n[1] * x[0],
                          ];
                          pluginState.pickPlane(
                            {
                              kind: 'construction',
                              constructionId: plane.id,
                              origin: datum.origin,
                              x,
                              y,
                              normal: n,
                            },
                            null,
                            pluginToolPickMode?.kind === 'plane'
                              ? pluginToolPickMode.inputId
                              : multiPlaneInput?.id,
                          );
                        }
                      } else if (sectionActive) {
                        const datum = useDocumentStore.getState().document.datums[plane.id];
                        if (datum) useSectionAnalysisStore.getState().setPlane(datum.origin, datum.direction);
                      } else if (event.shiftKey) {
                        const range = rangeIdsBetween(
                          constructionPlanes.map((p) => p.id),
                          planeAnchorRef.current,
                          plane.id,
                        );
                        setFeatures(range, event.ctrlKey || event.metaKey);
                      } else if (event.ctrlKey || event.metaKey) {
                        clickFeature(plane.id, true);
                        planeAnchorRef.current = plane.id;
                      } else {
                        select(plane.id);
                        planeAnchorRef.current = plane.id;
                      }
                    }}
                    onDoubleClick={() => {
                      if (!kernelAcceptsModelEdits()) return;
                      select(plane.id);
                      useConstructionPlaneStore.getState().edit(plane);
                    }}
                    onMouseEnter={() => hover(plane.id)}
                    onMouseLeave={() => hover(null)}
                    style={nameBtn(isSelected)}
                  >
                    <ConstructionPlaneMark size={13} />
                    <span style={label}>{tDefaultName(plane.name)}</span>
                  </button>
                </div>
              );
            })}
        </section>
      )}
      {analyses.length > 0 && (
        <section style={group}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              style={header}
              aria-expanded={open.analysis}
              onClick={() => setOpen((s) => ({ ...s, analysis: !s.analysis }))}
            >
              {open.analysis ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {t('browser.analyses')}
            </button>
          </div>
          {open.analysis &&
            analyses.map((item) => {
              const isEditing = sectionActive && sectionEditingId === item.id;
              return (
                <div
                  key={item.id}
                  style={chip(isEditing, !item.visible)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setMenu({ kind: 'analysis', item, x: e.clientX, y: e.clientY });
                  }}
                >
                  <button
                    type="button"
                    aria-label={item.visible ? t('chrA.browser.hideItem', { name: item.name }) : t('chrA.browser.showItem', { name: item.name })}
                    title={item.visible ? t('chrA.browser.hide') : t('chrA.browser.show')}
                    onClick={() => setAnalysisVisible(item.id, !item.visible)}
                    style={eye}
                  >
                    {item.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                  <button
                    type="button"
                    aria-label={tDefaultName(item.name)}
                    title={t('chrA.browser.doubleOrRightClickEdit', { name: tDefaultName(item.name) })}
                    onDoubleClick={() => {
                      if (!kernelAcceptsModelEdits()) return;
                      useSectionAnalysisStore.getState().edit(item);
                    }}
                    style={nameBtn(isEditing)}
                  >
                    <SectionBadgeMark size={13} />
                    <span style={label}>{tDefaultName(item.name)}</span>
                  </button>
                </div>
              );
            })}
        </section>
      )}
      </div>
      </div>
      {menu && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={
            menu.kind === 'appearance' || menu.kind === 'solidText' || menu.kind === 'printProfile' || menu.kind === 'bodyPrintProfile'
              ? menu.label
              : menu.kind === 'analysis'
                ? tDefaultName(menu.item.name)
                : menu.kind === 'construction'
                  ? tDefaultName(menu.feature.name)
                  : menu.kind === 'sketchText'
                    ? menu.text.content || t('chrA.browser.textFallback')
                  : menu.kind === 'svgGroup'
                    ? menu.group.name
                    : menu.kind === 'canvas'
                      ? menu.canvas.name
                      : menu.kind === 'pattern' || menu.kind === 'corner' || menu.kind === 'mirror' || menu.kind === 'offset'
                        ? menu.title
                        : menu.kind === 'section'
                          ? menu.section === 'settings'
                            ? t('browser.designSettings')
                            : menu.section === 'sketches'
                              ? t('browser.sketches')
                              : t('browser.bodies')
                          : tDefaultName(menu.name)
          }
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 190)),
            top: Math.max(
              8,
              Math.min(
                menu.y,
                window.innerHeight -
                  (menu.kind === 'body'
                    ? printProfileSubmenuOpen
                      ? 440
                      : 340
                    : menu.kind === 'svgGroup'
                      ? 170
                      : menu.kind === 'analysis' || menu.kind === 'canvas'
                        ? 150
                        : menu.kind === 'pattern' || menu.kind === 'mirror' || menu.kind === 'offset'
                          ? 210
                          : menu.kind === 'corner'
                            ? 170
                          : menu.kind === 'construction' || menu.kind === 'sketch' || menu.kind === 'solidText'
                            ? 130
                            : 100),
              ),
            ),
            zIndex: 90,
          }}
        >
          {menu.kind === 'bodyPrintProfile' ? (
            <>
              <MenuItem
                onClick={() => {
                  const bid = menu.bodyId;
                  setMenu(null);
                  usePrintOrientationStore.getState().open(bid);
                }}
              >
                <ArrowDownToLine size={13} style={{ flex: 'none', color: cssVar('accent') }} />
                <span>{t('chrA.browser.menu.printOrientation')}</span>
              </MenuItem>
              {document.bodies[menu.bodyId]?.printOrientation ? (
                <MenuItem
                  onClick={() => {
                    useDocumentStore.getState().dispatch({
                      type: 'body.setPrintOrientation',
                      version: 1,
                      params: { bodyId: menu.bodyId, orientation: null },
                      meta: { source: 'ui', label: 'Reset Print Orientation' },
                    });
                    setMenu(null);
                  }}
                >
                  {t('chrA.browser.menu.resetPrintOrientation')}
                </MenuItem>
              ) : null}
              <MenuItem
                danger
                onClick={() => {
                  useDocumentStore.getState().dispatch({
                    type: 'body.setPrintProfile',
                    version: 1,
                    params: { bodyIds: [menu.bodyId], printProfileId: null },
                    meta: { source: 'ui', label: 'Unassign Print Profile from Body' },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.unassignFromBody')}
              </MenuItem>
            </>
          ) : menu.kind === 'printProfile' ? (
            <>
              <MenuItem
                onClick={() => {
                  const target = (document.printProfiles ?? []).find((p) => p.id === menu.id);
                  const { x, y } = menu;
                  setMenu(null);
                  if (target) {
                    setPrintProfileQuickAdd({ x: x + 6, y, editProfile: target });
                  }
                }}
              >
                <Pencil size={12} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('chrA.browser.menu.editPrintProfile')}</span>
              </MenuItem>
              {typeof menu.materialIdx === 'number' && menu.materialIdx > 0 ? (
                <MenuItem
                  onClick={() => {
                    const target = (document.printProfiles ?? []).find((p) => p.id === menu.id);
                    if (target) {
                      const mats = profileMaterials(target);
                      const chosen = mats[menu.materialIdx!];
                      if (chosen) {
                        const reordered = [chosen, ...mats.filter((_, i) => i !== menu.materialIdx)];
                        useDocumentStore.getState().dispatch({
                          type: 'doc.updatePrintProfile',
                          version: 1,
                          params: {
                            id: target.id,
                            materialId: chosen.id,
                            material: chosen,
                            materials: reordered,
                          },
                          meta: { source: 'ui', label: `Set ${chosen.name} as Default Filament` },
                        });
                      }
                    }
                    setMenu(null);
                  }}
                >
                  <Star size={12} style={{ flex: 'none', color: cssVar('accent') }} />
                  <span>{t('chrA.browser.menu.setDefaultFilament')}</span>
                </MenuItem>
              ) : null}
              {(document.printProfiles?.length ?? 0) >= 2 && !menu.isDefault ? (
                <MenuItem
                  onClick={() => {
                    useDocumentStore.getState().dispatch({
                      type: 'doc.updatePrintProfile',
                      version: 1,
                      params: { id: menu.id, isDefault: true },
                      meta: { source: 'ui', label: 'Set Default Print Profile' },
                    });
                    setMenu(null);
                  }}
                >
                  {t('chrA.browser.menu.setAsDefault')}
                </MenuItem>
              ) : null}
              <MenuItem
                danger
                onClick={() => {
                  useDocumentStore.getState().dispatch({
                    type: 'doc.removePrintProfile',
                    version: 1,
                    params: { id: menu.id },
                    meta: { source: 'ui', label: 'Remove Print Profile from Design' },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.removeFromDesign')}
              </MenuItem>
            </>
          ) : menu.kind === 'section' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (menu.section === 'settings') {
                    setOpen({
                      settings: true,
                      sketches: true,
                      bodies: true,
                      construction: true,
                      analysis: true,
                    });
                  } else if (menu.section === 'sketches') {
                    setOpen((s) => ({ ...s, sketches: true }));
                    setExpandedSketches(Object.fromEntries(sketches.map((s) => [s.id, true])));
                  } else {
                    setOpen((s) => ({ ...s, bodies: true }));
                    setExpandedBodies(Object.fromEntries(bodyList.map((b) => [b.id, true])));
                  }
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.expandAll')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (menu.section === 'settings') {
                    setOpen({
                      settings: false,
                      sketches: false,
                      bodies: false,
                      construction: false,
                      analysis: false,
                    });
                  } else if (menu.section === 'sketches') {
                    setExpandedSketches(Object.fromEntries(sketches.map((s) => [s.id, false])));
                  } else {
                    setExpandedBodies(Object.fromEntries(bodyList.map((b) => [b.id, false])));
                  }
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.collapseAll')}
              </MenuItem>
              {canSwapSections && (menu.section === 'sketches' || menu.section === 'bodies') && (
                <>
                  <div style={menuDividerStyle} />
                  <MenuItem
                    onClick={() => {
                      setBodiesFirst((prev) => !prev);
                      setMenu(null);
                    }}
                  >
                    <ArrowUpDown size={13} style={{ flex: 'none', opacity: 0.85 }} />
                    <span>
                      {bodiesFirst ? t('chrA.browser.menu.moveSketchesAbove') : t('chrA.browser.menu.moveBodiesAbove')}
                    </span>
                  </MenuItem>
                </>
              )}
            </>
          ) : menu.kind === 'solidText' ? (
            <>
              <MenuItem
                onClick={() => {
                  const feat = menu.feature;
                  setMenu(null);
                  useTextSession.getState().editSolidFeature(feat);
                }}
              >
                {t('chrA.browser.menu.editText')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const feat = menu.feature;
                  setMenu(null);
                  toggleFeatureRepresentation(feat);
                }}
              >
                {menu.feature.params.representation === 'mesh' ? t('ws.featureMenu.switchToBrep') : t('ws.featureMenu.switchToMesh')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const id = menu.feature.id;
                  setMenu(null);
                  const copy = duplicateSolidText(id);
                  if (copy) select(copy.id);
                }}
              >
                {t('common.duplicate')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const id = menu.feature.id;
                  setMenu(null);
                  const textSess = useTextSession.getState();
                  if (textSess.active && textSess.editingFeatureId === id) {
                    textSess.close();
                  }
                  useDocumentStore.getState().dispatch({
                    type: 'feature.delete',
                    version: 1,
                    params: { id },
                    meta: { source: 'ui', label: 'Delete Text' },
                  });
                  if (featureIdOf(useSelectionStore.getState().items) === id) {
                    useSelectionStore.getState().clearFeature();
                  }
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          ) : menu.kind === 'appearance' ? (
            <>
              <MenuItem
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  useAppearanceStore.getState().editGroup(id);
                }}
              >
                {t('chrA.browser.menu.editAppearance')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  const { id, bodyId, isLinked } = menu;
                  setMenu(null);
                  if (isLinked) {
                    useAppearanceStore.getState().deleteGroupFromBody(id, bodyId);
                  } else {
                    useAppearanceStore.getState().deleteGroup(id);
                  }
                }}
              >
                {menu.isLinked ? t('chrA.browser.menu.deleteFromBody', { name: menu.bodyName }) : t('chrA.browser.menu.deleteAppearance')}
              </MenuItem>
              {menu.isLinked ? (
                <MenuItem
                  danger
                  onClick={() => {
                    const id = menu.id;
                    setMenu(null);
                    useAppearanceStore.getState().deleteGroup(id);
                  }}
                >
                  {t('chrA.browser.menu.deleteFromAllLinked')}
                </MenuItem>
              ) : null}
            </>
          ) : menu.kind === 'offset' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useSketchStore.getState().editOffset(menu.sketchId, menu.relation.id);
                  setMenu(null);
                }}
              >
                {t('common.edit')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const session = useSketchStore.getState();
                  if (session.editingOffsetId === menu.relation.id) session.cancel();
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.unhookOffset',
                      version: 1,
                      params: { sketch: menu.sketchId, offsetId: menu.relation.id },
                      meta: { source: 'ui', label: `Unhook ${menu.title}` },
                    });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.unhookFailed', { title: menu.title }), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.unhook')}
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const session = useSketchStore.getState();
                  if (session.editingOffsetId === menu.relation.id) session.cancel();
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.deleteOffset',
                      version: 1,
                      params: { sketch: menu.sketchId, offsetId: menu.relation.id },
                      meta: { source: 'ui', label: `Delete ${menu.title}` },
                    });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.deleteFailed', { title: menu.title }), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          ) : menu.kind === 'mirror' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useSketchStore.getState().editMirror(menu.sketchId, menu.relation.id);
                  setMenu(null);
                }}
              >
                {t('common.edit')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const session = useSketchStore.getState();
                  if (session.editingMirrorId === menu.relation.id) session.cancel();
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.unhookMirror',
                      version: 1,
                      params: { sketch: menu.sketchId, mirrorId: menu.relation.id },
                      meta: { source: 'ui', label: `Unhook ${menu.title}` },
                    });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.unhookFailed', { title: menu.title }), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.unhook')}
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.deleteMirror',
                      version: 1,
                      params: { sketch: menu.sketchId, mirrorId: menu.relation.id },
                      meta: { source: 'ui', label: `Delete ${menu.title}` },
                    });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.deleteFailed', { title: menu.title }), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          ) : menu.kind === 'corner' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useSketchStore.getState().editCorner(menu.sketchId, menu.relation.id);
                  setMenu(null);
                }}
              >
                {t('common.edit')}
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.deleteCorner',
                      version: 1,
                      params: { sketch: menu.sketchId, cornerId: menu.relation.id },
                    meta: { source: 'ui', label: `Delete ${menu.title}` },
                  });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.deleteFailed', { title: menu.title }), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          ) : menu.kind === 'pattern' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  if (menu.pattern.kind === 'path') {
                    useSketchPatternPathStore.getState().edit(menu.sketchId, menu.pattern);
                  } else {
                    useSketchStore.getState().editPattern(menu.sketchId, menu.pattern.id);
                  }
                  setMenu(null);
                }}
              >
                {t('common.edit')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const session = useSketchStore.getState();
                  if (session.editingPatternId === menu.pattern.id) session.cancel();
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.unhookPattern',
                      version: 1,
                      params: { sketch: menu.sketchId, patternId: menu.pattern.id },
                      meta: { source: 'ui', label: `Unhook ${menu.title}` },
                    });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.unhookFailed', { title: menu.title }), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.unhook')}
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  try {
                    useDocumentStore.getState().dispatch({
                      type: 'sketch.deletePattern',
                      version: 1,
                      params: { sketch: menu.sketchId, patternId: menu.pattern.id },
                      meta: { source: 'ui', label: 'Delete pattern' },
                    });
                  } catch (err) {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.deletePatternFailed'), { kind: 'error' });
                  }
                  setMenu(null);
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          ) : menu.kind === 'sketch' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  select(menu.id);
                  openSketch(menu.id, true);
                  setMenu(null);
                }}
              >
                {t('ws.featureMenu.editSketch')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const { id, name } = menu;
                  setMenu(null);
                  useCalibrateStore.getState().open({ kind: 'sketch', sketchId: id, label: name });
                }}
              >
                Calibrate
              </MenuItem>
              <MenuItem onClick={() => startSketchRename(menu.id, menu.name)}>{t('common.rename')}</MenuItem>
              {(() => {
                const selectedSketchIds = selectedFeatureIds.filter((fid) =>
                  sketches.some((s) => s.id === fid),
                );
                const targets =
                  selectedSketchIds.length > 1 && selectedSketchIds.includes(menu.id)
                    ? selectedSketchIds
                    : [menu.id];
                const anyVis = targets.some((tid) => sketches.find((s) => s.id === tid)?.visible !== false);
                return (
                  <>
                    <MenuItem
                      onClick={() => {
                        setFeaturesVisible(targets, !anyVis);
                        setMenu(null);
                      }}
                    >
                      {targets.length > 1
                        ? anyVis
                          ? t('chrA.browser.menu.hideSketches', { count: targets.length })
                          : t('chrA.browser.menu.showSketches', { count: targets.length })
                        : anyVis
                          ? t('chrA.browser.menu.hideSketch')
                          : t('chrA.browser.menu.showSketch')}
                    </MenuItem>
                    <div style={menuDividerStyle} />
                    <MenuItem danger onClick={() => deleteSketches(targets)}>
                      {targets.length > 1 ? t('chrA.browser.menu.deleteSketches', { count: targets.length }) : t('ws.featureMenu.deleteSketch')}
                    </MenuItem>
                  </>
                );
              })()}
            </>
          ) : menu.kind === 'sketchText' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  openSketch(menu.sketchId, true);
                  useTextSession.getState().selectText(menu.sketchId, menu.text);
                  setMenu(null);
                }}
              >
                {t('common.edit')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const copy = duplicateSketchText(menu.sketchId, menu.text.id);
                  if (copy) {
                    useSelectionStore
                      .getState()
                      .clickCurve({ kind: 'line', sketchId: menu.sketchId, lineId: copy.id }, false);
                  }
                  setMenu(null);
                }}
              >
                {t('common.duplicate')}
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.deleteText',
                    version: 1,
                    params: { sketch: menu.sketchId, textId: menu.text.id },
                    meta: { source: 'ui', label: 'Delete Sketch Text' },
                  });
                  setMenu(null);
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          ) : menu.kind === 'svgGroup' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  select(menu.sketchId);
                  useAssetPlaceStore.getState().editExistingSvgGroup(menu.sketchId, menu.group);
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.editPlacement')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const { sketchId, group } = menu;
                  setMenu(null);
                  useCalibrateStore
                    .getState()
                    .open({ kind: 'svgGroup', sketchId, groupId: group.id, label: group.name });
                }}
              >
                Calibrate
              </MenuItem>
              {(menu.group.initialPolylines && menu.group.initialPolylines.length > 0) ||
              menu.group.assetId ? (
                <MenuItem
                  onClick={() => {
                    if (!kernelAcceptsModelEdits()) return;
                    const { sketchId, group } = menu;
                    setMenu(null);
                    void resetSvgGroupFromAsset(sketchId, group);
                  }}
                >
                  {t('chrA.browser.menu.resetOriginalAsset')}
                </MenuItem>
              ) : null}
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.unlinkSvgGroup',
                    version: 1,
                    params: { sketch: menu.sketchId, groupId: menu.group.id },
                    meta: { source: 'ui', label: `Convert ${menu.group.name} to lines` },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.convertPlainLines')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.deleteSvgGroup',
                    version: 1,
                    params: { sketch: menu.sketchId, groupId: menu.group.id },
                    meta: { source: 'ui', label: `Delete SVG ${menu.group.name}` },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.deleteSvg')}
              </MenuItem>
            </>
          ) : menu.kind === 'canvas' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  select(menu.sketchId);
                  useAssetPlaceStore.getState().editExistingCanvas(menu.sketchId, menu.canvas);
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.editPlacement')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const { sketchId, canvas } = menu;
                  setMenu(null);
                  useCalibrateStore
                    .getState()
                    .open({ kind: 'canvas', sketchId, canvasId: canvas.id, label: canvas.name });
                }}
              >
                Calibrate
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const pw = menu.canvas.pixelWidth > 0 ? menu.canvas.pixelWidth : menu.canvas.widthMm;
                  const ph = menu.canvas.pixelHeight > 0 ? menu.canvas.pixelHeight : menu.canvas.heightMm;
                  const naturalH = Math.max(0.5, menu.canvas.widthMm * (ph / Math.max(pw, 1e-6)));
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.updateCanvas',
                    version: 1,
                    params: {
                      sketch: menu.sketchId,
                      canvasId: menu.canvas.id,
                      patch: { heightMm: naturalH },
                    },
                    meta: { source: 'ui', label: `Reset aspect ${menu.canvas.name}` },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.resetAspectRatio')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useDocumentStore.getState().dispatch({
                    type: 'sketch.deleteCanvas',
                    version: 1,
                    params: { sketch: menu.sketchId, canvasId: menu.canvas.id },
                    meta: { source: 'ui', label: `Delete Image ${menu.canvas.name}` },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.deleteImage')}
              </MenuItem>
            </>
          ) : menu.kind === 'analysis' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useSectionAnalysisStore.getState().edit(menu.item);
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.editSection')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useDocumentStore.getState().dispatch({
                    type: 'analysis.section.update',
                    version: 1,
                    params: { id: menu.item.id, flipped: !menu.item.flipped },
                    meta: { source: 'ui', label: 'Flip Section' },
                  });
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.flipSide')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  setAnalysisVisible(menu.item.id, !menu.item.visible);
                  setMenu(null);
                }}
              >
                {menu.item.visible ? t('chrA.browser.menu.hideSection') : t('chrA.browser.menu.showSection')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem danger onClick={() => deleteAnalysis(menu.item.id)}>
                {t('chrA.browser.menu.deleteSection')}
              </MenuItem>
            </>
          ) : menu.kind === 'construction' ? (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  useConstructionPlaneStore.getState().edit(menu.feature);
                  setMenu(null);
                }}
              >
                {t('chrA.browser.menu.editPlane')}
              </MenuItem>
              {(() => {
                const selectedPlaneIds = selectedFeatureIds.filter((fid) =>
                  constructionPlanes.some((p) => p.id === fid),
                );
                const targets =
                  selectedPlaneIds.length > 1 && selectedPlaneIds.includes(menu.feature.id)
                    ? selectedPlaneIds
                    : [menu.feature.id];
                const anyVis = targets.some(
                  (tid) => constructionPlanes.find((p) => p.id === tid)?.visible !== false,
                );
                return (
                  <>
                    <MenuItem
                      onClick={() => {
                        setFeaturesVisible(targets, !anyVis);
                        setMenu(null);
                      }}
                    >
                      {targets.length > 1
                        ? anyVis
                          ? t('chrA.browser.menu.hidePlanes', { count: targets.length })
                          : t('chrA.browser.menu.showPlanes', { count: targets.length })
                        : anyVis
                          ? t('chrA.browser.menu.hidePlane')
                          : t('chrA.browser.menu.showPlane')}
                    </MenuItem>
                    <div style={menuDividerStyle} />
                    <MenuItem danger onClick={() => deleteConstructions(targets)}>
                      {targets.length > 1 ? t('chrA.browser.menu.deletePlanes', { count: targets.length }) : t('chrA.browser.menu.deletePlane')}
                    </MenuItem>
                  </>
                );
              })()}
            </>
          ) : (
            <>
              <MenuItem
                onClick={() => {
                  if (!kernelAcceptsModelEdits()) return;
                  const { id, name } = menu;
                  setMenu(null);
                  useCalibrateStore.getState().open({ kind: 'body', bodyId: id, label: name });
                }}
              >
                Calibrate
              </MenuItem>
              <MenuItem
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('gcad:center-orbit', { detail: { bodyId: menu.id } }));
                  setMenu(null);
                }}
              >
                <Orbit size={14} style={{ flex: 'none', color: cssVar('palette-primitives') }} />
                <span>{t('ws.featureMenu.centerOrbit')}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('gcad:reset-orbit'));
                  setMenu(null);
                }}
              >
                <Focus size={14} style={{ flex: 'none', color: cssVar('palette-primitives') }} />
                <span>{t('ws.featureMenu.resetOrbit')}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const id = menu.id;
                  setMenu(null);
                  usePrintStore.getState().open({ onlyBodyId: id });
                }}
              >
                <Printer size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('tool.file:print')}</span>
              </MenuItem>
              {(() => {
                const targets =
                  selectedBodyIds.length > 1 && selectedBodyIds.includes(menu.id)
                    ? selectedBodyIds
                    : [menu.id];
                const docProfiles = document.printProfiles ?? [];
                if (docProfiles.length === 0) return null;
                const resolved = resolveBodyPrintProfile(document, menu.id);
                const hasExplicitOverride = Boolean(document.bodies[menu.id]?.printProfileId);
                return (
                  <>
                    <MenuItem
                      onClick={() => setPrintProfileSubmenuOpen((v) => !v)}
                    >
                      <SlidersHorizontal size={14} style={{ flex: 'none', opacity: 0.9 }} />
                      <span style={{ flex: 1 }}>{t('chrA.browser.menu.printProfile')}</span>
                      {printProfileSubmenuOpen ? (
                        <ChevronDown size={12} style={{ opacity: 0.7 }} />
                      ) : (
                        <ChevronRight size={12} style={{ opacity: 0.7 }} />
                      )}
                    </MenuItem>
                    {printProfileSubmenuOpen ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 1,
                          padding: '2px 0 4px 12px',
                          borderLeft: `1px solid ${cssVar('border')}`,
                          marginLeft: 12,
                        }}
                      >
                        {docProfiles.map((dp) => {
                          const isCurrent = resolved?.profile.id === dp.id;
                          return (
                            <MenuItem
                              key={dp.id}
                              onClick={() => {
                                useDocumentStore.getState().dispatch({
                                  type: 'body.setPrintProfile',
                                  version: 1,
                                  params: { bodyIds: targets, printProfileId: dp.id },
                                  meta: { source: 'ui', label: `Assign ${documentProfileLabel(dp)}` },
                                });
                                setMenu(null);
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'flex-start',
                                  flex: 1,
                                  minWidth: 0,
                                  lineHeight: 1.25,
                                }}
                              >
                                <span style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>
                                  {dp.printer.name}
                                  {dp.isDefault && docProfiles.length > 1 ? ` ${t('chrA.browser.menu.defaultParen')}` : ''}
                                </span>
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    fontSize: 10,
                                    color: cssVar('text-muted'),
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {profileMaterials(dp).map((m, idx) =>
                                    m.color ? (
                                      <span
                                        key={`${m.id}_${idx}`}
                                        style={{
                                          width: 6,
                                          height: 6,
                                          borderRadius: '50%',
                                          background: m.color,
                                          border: '1px solid rgba(255,255,255,0.28)',
                                          flex: 'none',
                                        }}
                                      />
                                    ) : null,
                                  )}
                                  <span>
                                    {profileMaterials(dp)
                                      .map((m) => m.name)
                                      .join(', ')}
                                  </span>
                                </span>
                              </div>
                              {isCurrent ? <Check size={12} style={{ flex: 'none', color: cssVar('accent') }} /> : null}
                            </MenuItem>
                          );
                        })}
                        {resolved?.profile.material.color ? (
                          <MenuItem
                            onClick={() => {
                              const col = resolved.profile.material.color!;
                              for (const tid of targets) {
                                useDocumentStore.getState().dispatch({
                                  type: 'appearance.apply',
                                  version: 1,
                                  params: {
                                    bodyId: tid,
                                    appearance: { color: col, material: '3d-printed' },
                                  },
                                  meta: { source: 'ui', label: 'Apply Filament Color' },
                                });
                              }
                              setMenu(null);
                            }}
                          >
                            <Palette size={12} style={{ flex: 'none', opacity: 0.9 }} />
                            <span>{t('chrA.browser.menu.applyFilamentColor')}</span>
                          </MenuItem>
                        ) : null}
                        <MenuItem
                          onClick={() => {
                            const bid = menu.id;
                            setMenu(null);
                            setPrintProfileSubmenuOpen(false);
                            usePrintOrientationStore.getState().open(bid);
                          }}
                        >
                          <ArrowDownToLine size={12} style={{ flex: 'none', color: cssVar('accent') }} />
                          <span>{t('chrA.browser.menu.printOrientation')}</span>
                        </MenuItem>
                        {document.bodies[menu.id]?.printOrientation ? (
                          <MenuItem
                            onClick={() => {
                              useDocumentStore.getState().dispatch({
                                type: 'body.setPrintOrientation',
                                version: 1,
                                params: { bodyId: menu.id, orientation: null },
                                meta: { source: 'ui', label: 'Reset Print Orientation' },
                              });
                              setMenu(null);
                            }}
                          >
                            {t('chrA.browser.menu.resetPrintOrientation')}
                          </MenuItem>
                        ) : null}
                        {document.bodies[menu.id]?.printProfileId !== NO_PRINT_PROFILE_ID ? (
                          <MenuItem
                            onClick={() => {
                              useDocumentStore.getState().dispatch({
                                type: 'body.setPrintProfile',
                                version: 1,
                                params: { bodyIds: targets, printProfileId: NO_PRINT_PROFILE_ID },
                                meta: { source: 'ui', label: 'Mark as Not 3D Printed' },
                              });
                              setMenu(null);
                            }}
                          >
                            {t('chrA.browser.menu.not3dPrinted')}
                          </MenuItem>
                        ) : null}
                        {hasExplicitOverride && document.bodies[menu.id]?.printProfileId !== NO_PRINT_PROFILE_ID ? (
                          <MenuItem
                            danger
                            onClick={() => {
                              useDocumentStore.getState().dispatch({
                                type: 'body.setPrintProfile',
                                version: 1,
                                params: { bodyIds: targets, printProfileId: null },
                                meta: { source: 'ui', label: 'Unassign Print Profile from Body' },
                              });
                              setMenu(null);
                            }}
                          >
                            {t('chrA.browser.menu.unassignFromBody')}
                          </MenuItem>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                );
              })()}
              <MenuItem
                onClick={() => {
                  useSettingsStore.getState().openSettings('import-export', 'export', menu.id);
                  setMenu(null);
                }}
              >
                <Download size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('tool.file:export')}</span>
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const { id, name } = menu;
                  setMenu(null);
                  void newDesignFromBody(id, name).catch((err) => {
                    toast(err instanceof Error ? err.message : t('chrA.browser.toast.openNewDesignFailed', { name }), {
                      kind: 'error',
                    });
                  });
                }}
              >
                <FilePlus2 size={14} style={{ flex: 'none', opacity: 0.9 }} />
                <span>{t('chrA.browser.menu.newDesignWithPart')}</span>
              </MenuItem>
              <div style={menuDividerStyle} />
              {(() => {
                const targets =
                  selectedBodyIds.length > 1 && selectedBodyIds.includes(menu.id)
                    ? selectedBodyIds
                    : [menu.id];
                const anyVis = targets.some((tid) => bodyList.find((b) => b.id === tid)?.visible !== false);
                return (
                  <>
                    <MenuItem onClick={() => duplicateBodies(targets)}>
                      <Copy size={14} style={{ flex: 'none', opacity: 0.9 }} />
                      <span>{targets.length > 1 ? t('chrA.browser.menu.duplicateBodies', { count: targets.length }) : t('common.duplicate')}</span>
                    </MenuItem>
                    <MenuItem onClick={() => startBodyRename(menu.id, menu.name)}>
                      {t('common.rename')}
                    </MenuItem>
                    <MenuItem
                      onClick={() => {
                        setBodiesVisible(targets, !anyVis);
                        setMenu(null);
                      }}
                    >
                      {targets.length > 1
                        ? anyVis
                          ? t('chrA.browser.menu.hideBodies', { count: targets.length })
                          : t('chrA.browser.menu.showBodies', { count: targets.length })
                        : anyVis
                          ? t('chrA.browser.menu.hideBody')
                          : t('chrA.browser.menu.showBody')}
                    </MenuItem>
                    {menu.deletable && (
                      <MenuItem danger onClick={() => deleteBodies(targets)}>
                        {targets.length > 1 ? t('chrA.browser.menu.deleteBodies', { count: targets.length }) : t('chrA.browser.menu.deleteBody')}
                      </MenuItem>
                    )}
                  </>
                );
              })()}
            </>
          )}
        </div>
      )}
      {historyMenu && !waiting && (
        <HistoryMenu
          x={historyMenu.x}
          y={historyMenu.y}
          undoStack={undoStack}
          redoStack={redoStack}
          onUndoSteps={(count) => {
            if (!kernelAcceptsModelEdits()) return;
            undoMany(count);
          }}
          onRedoSteps={(count) => {
            if (!kernelAcceptsModelEdits()) return;
            redoMany(count);
          }}
          onClose={() => setHistoryMenu(null)}
        />
      )}
      {printProfileQuickAdd && (
        <PrintProfileQuickAdd
          x={printProfileQuickAdd.x}
          y={printProfileQuickAdd.y}
          assignBodyIds={printProfileQuickAdd.assignBodyIds}
          editProfile={printProfileQuickAdd.editProfile}
          onClose={() => setPrintProfileQuickAdd(null)}
        />
      )}
      {sectionDrag && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: Math.max(8, sectionDrag.x + 12),
            top: Math.max(8, sectionDrag.y - 14),
            zIndex: surfaceZ + 50,
            pointerEvents: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '4px 9px',
            borderRadius: 7,
            background: cssVar('surface-solid'),
            border: `1px solid ${sectionDrag.swapReady ? cssVar('accent') : cssVar('border-strong')}`,
            boxShadow: '0 6px 18px rgba(0,0,0,0.32)',
            color: sectionDrag.swapReady ? cssVar('accent') : cssVar('text'),
            fontSize: 11.5,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          <ArrowUpDown size={12} />
          <span>
            {sectionDrag.swapReady
              ? sectionDrag.section === 'bodies'
                ? bodiesFirst
                  ? t('chrA.browser.placeBodiesBelow')
                  : t('chrA.browser.placeBodiesAbove')
                : bodiesFirst
                  ? t('chrA.browser.placeSketchesAbove')
                  : t('chrA.browser.placeSketchesBelow')
              : sectionDrag.section === 'bodies'
                ? t('browser.bodies')
                : t('browser.sketches')}
          </span>
        </div>
      )}
    </aside>
  );
}

const panel: CSSProperties = {
  position: 'absolute',
  top: 44,
  left: 3,
  zIndex: 60,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  minHeight: 0,
  pointerEvents: 'none',
  color: cssVar('text'),
  userSelect: 'none',
};

const browserScroll: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-end',
  direction: 'rtl',
  flex: '0 0 auto',
  minHeight: 0,
  overflowX: 'hidden',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  pointerEvents: 'none',
  touchAction: 'pan-y',
};

const browserScrollInner: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 8,
  direction: 'ltr',
  paddingLeft: 2,
  pointerEvents: 'none',
};

const group: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 2,
  pointerEvents: 'none',
};

const headerRow: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  pointerEvents: 'auto',
};

function historyBtn(enabled: boolean): CSSProperties {
  return {
    width: 20,
    height: 22,
    padding: 0,
    border: 'none',
    borderRadius: 5,
    background: cssVar('chrome-inset'),
    color: cssVar('text-muted'),
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: enabled ? 1 : 0.35,
    cursor: enabled ? 'pointer' : 'default',
    flex: 'none',
  };
}

function GroupEye({ showLabel, hideLabel, hidden, onClick }: { showLabel: string; hideLabel: string; hidden: boolean; onClick: () => void }) {
  const text = hidden ? showLabel : hideLabel;
  return (
    <button
      type="button"
      aria-label={text}
      title={text}
      onClick={onClick}
      style={{
        ...eye,
        borderRadius: 5,
        background: cssVar('chrome-inset'),
        color: hidden ? cssVar('text-faint') : cssVar('text-muted'),
      }}
    >
      {hidden ? <EyeOff size={12} /> : <Eye size={12} />}
    </button>
  );
}

const header: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 22,
  padding: '0 8px 0 4px',
  border: 'none',
  borderRadius: 5,
  background: cssVar('chrome-inset'),
  color: cssVar('text-muted'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  width: 'max-content',
  pointerEvents: 'auto',
};

function chip(on: boolean, hidden: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    marginLeft: 7,
    height: 22,
    paddingRight: 2,
    borderRadius: 5,
    background: on
      ? `linear-gradient(${cssVar('accent-soft')}, ${cssVar('accent-soft')}), ${cssVar('chrome-inset')}`
      : cssVar('chrome-inset'),
    color: on ? cssVar('accent') : hidden ? cssVar('text-faint') : cssVar('text'),
    width: 'max-content',
    maxWidth: 220,
    pointerEvents: 'auto',
  };
}

const eye: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 20,
  height: 22,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  flex: 'none',
};

function nameBtn(on: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 22,
    padding: '0 6px 0 0',
    border: 'none',
    background: 'transparent',
    color: on ? cssVar('accent') : 'inherit',
    cursor: 'pointer',
    minWidth: 0,
  };
}

const label: CSSProperties = {
  fontSize: 12,
  fontWeight: 500,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const renameInputStyle: CSSProperties = {
  width: 112,
  height: 18,
  padding: '0 4px',
  border: `1px solid ${cssVar('accent-border')}`,
  borderRadius: 3,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  fontFamily: 'inherit',
  outline: 'none',
};

const roleBadgeStyle: CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  opacity: 0.85,
  marginLeft: 2,
};

function ConstructionPlaneMark({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}>
      <path
        d="M2.5 9.5 8 12.5l5.5-3-5.5-3Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M8 6.5V3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SectionBadgeMark({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}>
      <path
        d="M3 5.3 8 2.6l5 2.7v5.4L8 13.4l-5-2.7Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.45"
        strokeLinejoin="round"
      />
      <path
        d="M5.2 3.9 10.8 6.9v5.6L5.2 9.5Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}
