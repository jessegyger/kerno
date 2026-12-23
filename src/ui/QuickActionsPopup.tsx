import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { pickedFacesOf, useSelectionStore } from '../session/selection';
import { toolSessionActive, useToolCoordinator } from '../session/toolCoordinator';
import { sketchTools, startRegisteredTool, type SketchToolDef } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useChromeInsets } from './chromeLayout';
import { useDeviceKind } from './deviceLayout';
import { SketchMark } from './marks';
import {
  computeQuickActionsPosition,
  quickActionGroupsFor,
  useQuickActionsStore,
} from './quickActionsStore';
import { useSettingsStore } from './settingsStore';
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
  return cssVar('palette-solid');
}

function buildEntry(id: string, byId: Map<string, SketchToolDef>): QuickActionEntry | null {
  if (id === 'createSketch') {
    return {
      id: 'createSketch',
      label: SHORT_LABELS.createSketch,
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
  return {
    id: tool.id,
    label: SHORT_LABELS[tool.id] ?? tool.label,
    icon: tool.icon,
    color: toolTint(tool),
    run: () => startRegisteredTool(tool.id),
  };
}

export function QuickActionsPopup() {
  const quickActions = useSettingsStore((s) => s.quickActions);
  const settingsOpen = useSettingsStore((s) => s.open);
  const assetsOpen = useAssetStore((s) => s.open);
  const fusionLibraryOpen = useFusionLibraryStore((s) => s.open);
  const printActive = usePrintStore((s) => s.active);
  const device = useDeviceKind();
  const chrome = useChromeInsets();

  const anchor = useQuickActionsStore((s) => s.anchor);
  const hide = useQuickActionsStore((s) => s.hide);
  const selectionCount = useSelectionStore((s) => s.items.length);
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

  const visible =
    enabled &&
    anchor !== null &&
    selectionCount > 0 &&
    !hasActiveTool &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;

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
    if (selectionCount === 0 || toolSessionActive()) {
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
  }, [anchor, selectionCount, activeToolId, hide]);

  const { primary, more } = useMemo<{
    primary: QuickActionEntry[];
    more: QuickActionEntry[];
  }>(() => {
    if (!anchor) return { primary: [], more: [] };
    const byId = new Map(sketchTools().map((t) => [t.id, t]));
    const groups = quickActionGroupsFor(anchor.kind);
    return {
      primary: groups.primary
        .map((id) => buildEntry(id, byId))
        .filter((e): e is QuickActionEntry => Boolean(e)),
      more: groups.more
        .map((id) => buildEntry(id, byId))
        .filter((e): e is QuickActionEntry => Boolean(e)),
    };
  }, [anchor]);

  if (!visible || !anchor || primary.length === 0) return null;

  const isPhone = device === 'phone';
  const chipSize = isPhone ? 30 : 32;
  const chipCount = primary.length + (more.length > 0 ? 1 : 0);
  const gap = 6;
  const estWidth = chipCount * chipSize + (chipCount - 1) * gap;
  const estHeight = chipSize;
  const pos = computeQuickActionsPosition(
    anchor,
    { width: estWidth, height: estHeight },
    viewport,
    chrome.toolbarTop + 8,
  );
  const openMenuUp = pos.top + chipSize + 150 > viewport.vh;
  const alignRight = pos.left + 150 > viewport.vw;

  const chipStyle = (hovered: boolean, color: string): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: chipSize,
    height: chipSize,
    padding: 0,
    borderRadius: '50%',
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
        aria-label="Quick actions"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          left: pos.left,
          top: pos.top,
          zIndex: 920,
          display: 'inline-flex',
          alignItems: 'center',
          gap,
          pointerEvents: 'auto',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          animation: 'gcad-qa-in 120ms ease-out',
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
          <div style={{ position: 'relative', display: 'inline-flex' }}>
            <button
              type="button"
              aria-label="More actions"
              aria-expanded={expanded}
              title="More actions"
              onMouseEnter={() => setHoveredId('__more')}
              onMouseLeave={() => setHoveredId(null)}
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((v) => !v);
              }}
              style={chipStyle(hoveredId === '__more' || expanded, cssVar('text-muted'))}
            >
              <MoreHorizontal size={15} />
            </button>

            {expanded ? (
              <div
                role="menu"
                aria-label="More quick actions"
                style={{
                  position: 'absolute',
                  ...(openMenuUp ? { bottom: chipSize + 6 } : { top: chipSize + 6 }),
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
    </>
  );
}
