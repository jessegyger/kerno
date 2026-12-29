import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal, Pencil } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { t as i18nT, tTool, useT } from '../i18n';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { useKernelStore } from '../kernel/client';
import { useMeasureStore } from '../measure/measureSession';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { curvesOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { toolSessionActive, useToolCoordinator } from '../session/toolCoordinator';
import { sketchTools, startRegisteredTool, toolForFeature, type SketchToolDef } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { findOwningFilletForEdge } from '../solid/filletSession';
import { isPlanarFace } from '../viewport/facePullMesh';
import { useChromeInsets } from './chromeLayout';
import { useDeviceKind } from './deviceLayout';
import { featureForFace, runFeatureAction } from './featureMenu';
import { SketchMark } from './marks';
import {
  computeQuickActionsPosition,
  quickActionGroupsFor,
  useQuickActionsStore,
} from './quickActionsStore';
import { useSettingsStore } from './settingsStore';
import { EdgeReadoutPill } from './SelectionReadout';
import { computeEdgeSelectionReadout } from './selectionReadoutMath';
import { cssVar } from './theme';

const SHORT_LABELS: Record<string, string> = {
  pushPull: 'Push/Pull',
  extrude: 'Extrude',
  move: 'Move',
  createSketch: 'Create Sketch',
  fillet: 'Fillet',
  chamfer3d: 'Chamfer',
  sketchFillet: 'Fillet',
  chamfer: 'Chamfer',
  offset: 'Offset',
  line: 'Line',
  rectangle: 'Rectangle',
  circle: 'Circle',
  arc: 'Arc',
  box: 'Box',
  cylinder: 'Cylinder',
  sphere: 'Sphere',
};

interface QuickActionEntry {
  id: string;
  label: string;
  icon: ReactNode;
  color: string;
  run: () => void;
}

function toolTint(tool: SketchToolDef): string {
  const sec = (tool.section ?? '').toLowerCase();
  if (sec.includes('sketch') || sec.includes('draw') || sec.includes('modify')) {
    return cssVar('palette-sketch');
  }
  if (sec.includes('primitive')) {
    return cssVar('palette-primitives');
  }
  return cssVar('palette-solid');
}

function buildEntry(id: string, byId: Map<string, SketchToolDef>): QuickActionEntry | null {
  if (id === 'createSketch') {
    return {
      id: 'createSketch',
      label: i18nT('ws.qa.createSketch'),
      icon: <SketchMark size={15} />,
      color: cssVar('palette-sketch'),
      run: () => {
        const faces = pickedFacesOf(useSelectionStore.getState().items);
        const face = faces[faces.length - 1];
        if (!face) return;
        useSketchStore
          .getState()
          .createSketchOnFace(face.origin, face.normal, face.outline ?? [], face.ref);
      },
    };
  }
  const tool = byId.get(id);
  if (!tool) return null;
  const label =
    tool.id === 'pushPull'
      ? i18nT('ws.qa.pushPull')
      : tTool(tool.id, SHORT_LABELS[tool.id] ?? tool.label);
  return {
    id: tool.id,
    label,
    icon: tool.icon,
    color: toolTint(tool),
    run: () => startRegisteredTool(tool.id),
  };
}

export function QuickActionsPopup() {
  const t = useT();
  const quickActions = useSettingsStore((s) => s.quickActions);
  const edgeReadout = useSettingsStore((s) => s.edgeReadout);
  const displayUnit = useSettingsStore((s) => s.displayUnit);
  const settingsOpen = useSettingsStore((s) => s.open);
  const assetsOpen = useAssetStore((s) => s.open);
  const fusionLibraryOpen = useFusionLibraryStore((s) => s.open);
  const printActive = usePrintStore((s) => s.active);
  const measureActive = useMeasureStore((s) => s.active);
  const device = useDeviceKind();
  const chrome = useChromeInsets();

  const anchor = useQuickActionsStore((s) => s.anchor);
  const hide = useQuickActionsStore((s) => s.hide);
  const selectionItems = useSelectionStore((s) => s.items);
  const selectionCount = selectionItems.length;
  const doc = useDocumentStore((s) => s.document);
  const docFeatures = doc.features;
  const featureCount = docFeatures.length;
  const solids = useKernelStore((s) => s.solids);
  const sketchMode = useSketchStore((s) => s.mode);
  // Subscribe so we re-render when tools start/stop, but check actual live session state.
  const activeToolId = useToolCoordinator((s) => s.activeToolId);
  const hasActiveTool = useMemo(() => toolSessionActive(), [activeToolId, anchor?.nonce]);

  const containerRef = useRef<HTMLDivElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  const enabled =
    quickActions === 'on' || (quickActions === 'auto' && device !== 'desktop');

  const isBlank = anchor?.kind === 'blank';
  const contextValid = isBlank ? featureCount === 0 && sketchMode === 'idle' : selectionCount > 0;

  const edgeReadoutSummary = useMemo(() => {
    void displayUnit;
    if (edgeReadout !== 'quick-actions' || isBlank || measureActive || selectionCount === 0) {
      return null;
    }
    return computeEdgeSelectionReadout(selectionItems, doc, solids);
  }, [edgeReadout, isBlank, measureActive, selectionCount, selectionItems, doc, solids, displayUnit]);

  const canShowPopup =
    anchor !== null &&
    contextValid &&
    !hasActiveTool &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;
  const showActions = enabled && canShowPopup;
  const showReadoutOnly = !enabled && canShowPopup && edgeReadoutSummary !== null;
  const visible = showActions || showReadoutOnly;

  useEffect(() => {
    setExpanded(false);
  }, [anchor?.nonce]);

  useEffect(() => {
    const onResize = () => setViewport({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Dismiss cleanly on Escape, wheel zoom, clearing selection, or a real camera drag.
  useEffect(() => {
    if (!anchor) return;
    if (!contextValid || toolSessionActive()) {
      hide();
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    const onWheel = () => hide();
    let downX = 0;
    let downY = 0;
    let tracking = false;
    let dragThreshold = 12;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current?.contains(e.target as Node)) return;
      downX = e.clientX;
      downY = e.clientY;
      dragThreshold = e.pointerType === 'mouse' ? 10 : 18;
      tracking = true;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!tracking) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > dragThreshold) {
        tracking = false;
        hide();
      }
    };
    const onPointerUp = () => {
      tracking = false;
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
    };
  }, [anchor, contextValid, activeToolId, hide]);

  const { primary, more } = useMemo<{
    primary: QuickActionEntry[];
    more: QuickActionEntry[];
  }>(() => {
    if (!anchor) return { primary: [], more: [] };
    const byId = new Map(sketchTools().map((t) => [t.id, t]));
    const groups = quickActionGroupsFor(anchor.kind);
    let primaryEntries = groups.primary
      .map((id) => buildEntry(id, byId))
      .filter((e): e is QuickActionEntry => Boolean(e));
    let moreEntries = groups.more
      .map((id) => buildEntry(id, byId))
      .filter((e): e is QuickActionEntry => Boolean(e));

    if (anchor.kind === 'face') {
      const faces = pickedFacesOf(selectionItems);
      const lastFace = faces[faces.length - 1];
      if (lastFace) {
        const solid = solids.find((s) => s.bodyId === lastFace.bodyId);
        const faceMesh = solid?.faces.find((f) =>
          lastFace.pickToken && f.pickToken
            ? f.pickToken === lastFace.pickToken
            : f.faceName === lastFace.faceName,
        );
        const faceIsPlanar = faceMesh
          ? faceMesh.geomType === 'plane' || isPlanarFace(faceMesh)
          : true;
        if (!faceIsPlanar) {
          primaryEntries = primaryEntries.filter((e) => e.id !== 'createSketch');
          moreEntries = moreEntries.filter((e) => e.id !== 'createSketch');
        }
        const owned = lastFace.faceName
          ? featureForFace(lastFace.faceName, docFeatures, solids)
          : undefined;
        const canEdit =
          owned && (owned.type === 'sketch' || Boolean(toolForFeature(owned.type)?.edit));
        if (owned && canEdit) {
          const editEntry: QuickActionEntry = {
            id: 'editFeature',
            label: owned.name ? t('ws.qa.editNamed', { name: owned.name }) : t('ws.qa.editFeature'),
            icon: <Pencil size={15} />,
            color: cssVar('accent'),
            run: () => runFeatureAction(owned, 'edit'),
          };
          if (owned.type === 'solid.fillet' || owned.type === 'solid.chamfer') {
            primaryEntries = [editEntry];
            const skipIds = new Set<string>();
            if (!faceIsPlanar) skipIds.add('createSketch');
            if (owned.type === 'solid.fillet' && !faceIsPlanar) {
              skipIds.add('pushPull');
              skipIds.add('extrude');
            }
            moreEntries = [
              ...groups.primary
                .filter((id) => !skipIds.has(id))
                .map((id) => buildEntry(id, byId))
                .filter((e): e is QuickActionEntry => Boolean(e)),
              ...moreEntries.filter((e) => !skipIds.has(e.id)),
            ];
          } else {
            moreEntries = [...moreEntries, editEntry];
          }
        }
      }
    } else if (anchor.kind === 'edge') {
      const edges = curvesOf(selectionItems).filter((c) => c.kind === 'edge');
      if (edges.length > 0) {
        const doc = useDocumentStore.getState().document;
        const firstOwner = findOwningFilletForEdge(edges[0].edgeName, doc, solids, edges[0].bodyId);
        if (
          firstOwner &&
          edges.every(
            (e) => findOwningFilletForEdge(e.edgeName, doc, solids, e.bodyId)?.id === firstOwner.id,
          )
        ) {
          const editEntry: QuickActionEntry = {
            id: 'editFeature',
            label: firstOwner.name ? t('ws.qa.editNamed', { name: firstOwner.name }) : t('ws.qa.editFillet'),
            icon: <Pencil size={15} />,
            color: cssVar('accent'),
            run: () => runFeatureAction(firstOwner, 'edit'),
          };
          primaryEntries = [editEntry];
          moreEntries = [...groups.primary.map((id) => buildEntry(id, byId)).filter((e): e is QuickActionEntry => Boolean(e)), ...moreEntries];
        }
      }
    }

    return { primary: primaryEntries, more: moreEntries };
  }, [anchor, selectionItems, docFeatures, solids]);

  if (!visible || !anchor || primary.length === 0) return null;

  const isPhone = device === 'phone';
  const chipSize = isBlank ? (isPhone ? 36 : 38) : isPhone ? 30 : 32;
  const chipCount = primary.length + (more.length > 0 ? 1 : 0);
  const gap = 6;
  const blankMoreHeight = 22;
  const estWidth = isBlank ? chipSize * 2 + gap : chipCount * chipSize + (chipCount - 1) * gap;
  const estHeight = isBlank
    ? chipSize * 2 + gap + (more.length > 0 ? blankMoreHeight + gap : 0)
    : chipSize;
  const pos = computeQuickActionsPosition(
    anchor,
    { width: estWidth, height: estHeight },
    viewport,
    chrome.toolbarTop + 8,
  );
  const openMenuUp = pos.top + estHeight + 150 > viewport.vh;
  const alignRight = pos.left + 150 > viewport.vw;

  const chipStyle = (hovered: boolean, color: string): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: chipSize,
    height: chipSize,
    padding: 0,
    borderRadius: isBlank ? 10 : '50%',
    border: `1px solid ${hovered ? cssVar('accent-border') : cssVar('border-strong')}`,
    background: hovered ? cssVar('accent-soft') : cssVar('chrome'),
    color,
    backdropFilter: 'blur(10px)',
    WebkitBackdropFilter: 'blur(10px)',
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.28)',
    cursor: 'pointer',
    transition: 'background 100ms ease, border-color 100ms ease, transform 100ms ease',
    WebkitTapHighlightColor: 'transparent',
    transform: 'scale(1)',
  });

  if (showReadoutOnly && edgeReadoutSummary) {
    return (
      <>
        <style>{`
          @keyframes gcad-qa-in {
            from { opacity: 0; transform: scale(0.92) translateY(2px); }
            to { opacity: 1; transform: scale(1) translateY(0); }
          }
        `}</style>
        <div
          key={anchor.nonce}
          ref={containerRef}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: pos.left,
            top: pos.top,
            zIndex: 920,
            pointerEvents: 'auto',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            animation: 'gcad-qa-in 120ms ease-out',
          }}
        >
          <EdgeReadoutPill summary={edgeReadoutSummary} compact />
        </div>
      </>
    );
  }

  return (
    <>
      <style>{`
        @keyframes gcad-qa-in {
          from { opacity: 0; transform: scale(0.88) translateY(2px); }
          to { opacity: 1; transform: scale(1) translateY(0); }
        }
      `}</style>
      <div
        key={anchor.nonce}
        ref={containerRef}
        role="toolbar"
        data-quick-actions="true"
        aria-label={isBlank ? t('ws.qa.startSketching') : t('ws.qa.quickActions')}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          zIndex: 920,
          display: 'inline-flex',
          flexDirection: 'column',
          alignItems: alignRight ? 'flex-end' : 'flex-start',
          gap: 5,
          pointerEvents: 'auto',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          animation: 'gcad-qa-in 120ms ease-out',
        }}
      >
        {edgeReadoutSummary ? <EdgeReadoutPill summary={edgeReadoutSummary} compact /> : null}
        <div
          style={{
            display: isBlank ? 'grid' : 'inline-flex',
            ...(isBlank ? { gridTemplateColumns: `repeat(2, ${chipSize}px)` } : { alignItems: 'center' }),
            gap,
          }}
        >
        {primary.map((action) => {
          const hovered = hoveredId === action.id;
          return (
            <button
              key={action.id}
              type="button"
              aria-label={action.label}
              title={action.label}
              onMouseEnter={() => setHoveredId(action.id)}
              onMouseLeave={() => setHoveredId(null)}
              onClick={(e) => {
                e.stopPropagation();
                hide();
                action.run();
              }}
              style={chipStyle(hovered, action.color)}
            >
              {action.icon}
            </button>
          );
        })}

        {more.length > 0 ? (
          <div
            style={{
              position: 'relative',
              display: 'inline-flex',
              ...(isBlank ? { gridColumn: '1 / -1' } : null),
            }}
          >
            <button
              type="button"
              aria-label={t('ws.qa.moreActions')}
              aria-expanded={expanded}
              title={isBlank ? t('ws.qa.primitivesTitle') : t('ws.qa.moreActions')}
              onMouseEnter={() => setHoveredId('__more')}
              onMouseLeave={() => setHoveredId(null)}
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((v) => !v);
              }}
              style={
                isBlank
                  ? {
                      ...chipStyle(hoveredId === '__more' || expanded, cssVar('text-muted')),
                      width: '100%',
                      height: blankMoreHeight,
                      borderRadius: 8,
                    }
                  : chipStyle(hoveredId === '__more' || expanded, cssVar('text-muted'))
              }
            >
              <MoreHorizontal size={15} />
            </button>

            {expanded ? (
              <div
                role="menu"
                aria-label={t('ws.qa.moreQuickActions')}
                style={{
                  position: 'absolute',
                  ...(openMenuUp
                    ? { bottom: (isBlank ? blankMoreHeight : chipSize) + 6 }
                    : { top: (isBlank ? blankMoreHeight : chipSize) + 6 }),
                  ...(alignRight ? { right: 0 } : { left: 0 }),
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  padding: 4,
                  minWidth: 136,
                  borderRadius: 10,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('chrome'),
                  backdropFilter: 'blur(12px)',
                  WebkitBackdropFilter: 'blur(12px)',
                  boxShadow: cssVar('shadow'),
                  animation: 'gcad-qa-in 110ms ease-out',
                }}
              >
                {more.map((action) => {
                  const hovered = hoveredId === action.id;
                  return (
                    <button
                      key={action.id}
                      type="button"
                      role="menuitem"
                      onMouseEnter={() => setHoveredId(action.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        hide();
                        action.run();
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        width: '100%',
                        padding: isPhone ? '7px 9px' : '6px 8px',
                        borderRadius: 7,
                        border: 'none',
                        background: hovered ? cssVar('accent-soft') : 'transparent',
                        color: cssVar('text'),
                        fontSize: 12.5,
                        fontWeight: 500,
                        textAlign: 'left',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        WebkitTapHighlightColor: 'transparent',
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: action.color,
                          flexShrink: 0,
                        }}
                      >
                        {action.icon}
                      </span>
                      <span>{action.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
        </div>
      </div>
    </>
  );
}
