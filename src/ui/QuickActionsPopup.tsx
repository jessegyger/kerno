import { useEffect, useMemo, useRef, useState } from 'react';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useSelectionStore } from '../session/selection';
import { useToolCoordinator } from '../session/toolCoordinator';
import { sketchTools, startRegisteredTool, type SketchToolDef } from '../sketch/registry';
import { useChromeInsets } from './chromeLayout';
import { useDeviceKind } from './deviceLayout';
import {
  computeQuickActionsPosition,
  quickActionToolIdsFor,
  useQuickActionsStore,
} from './quickActionsStore';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';

const SHORT_LABELS: Record<string, string> = {
  pushPull: 'Push/Pull',
  extrude: 'Extrude',
  move: 'Move',
  fillet: 'Fillet',
  chamfer3d: 'Chamfer',
  sketchFillet: 'Fillet',
  chamfer: 'Chamfer',
  offset: 'Offset',
};

function toolTint(tool: SketchToolDef): string {
  const sec = (tool.section ?? '').toLowerCase();
  if (sec.includes('sketch') || sec.includes('draw') || sec.includes('modify')) {
    return cssVar('palette-sketch');
  }
  return cssVar('palette-solid');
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
  const activeToolId = useToolCoordinator((s) => s.activeToolId);

  const pillRef = useRef<HTMLDivElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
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
    activeToolId === null &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;

  useEffect(() => {
    const onResize = () => setViewport({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Dismiss cleanly on Escape, wheel zoom, or clearing selection.
  useEffect(() => {
    if (!anchor) return;
    if (selectionCount === 0 || activeToolId !== null) {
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
    const onPointerDown = (e: PointerEvent) => {
      if (pillRef.current?.contains(e.target as Node)) return;
      downX = e.clientX;
      downY = e.clientY;
      tracking = true;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!tracking) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8) {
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

  const actions = useMemo(() => {
    if (!anchor) return [];
    const byId = new Map(sketchTools().map((t) => [t.id, t]));
    return quickActionToolIdsFor(anchor.kind)
      .map((id) => byId.get(id))
      .filter((t): t is SketchToolDef => Boolean(t));
  }, [anchor]);

  if (!visible || !anchor || actions.length === 0) return null;

  const isTouch = device !== 'desktop';
  const btnSize = isTouch ? 36 : 32;
  const estWidth = actions.length * (btnSize + 2) + (actions.length - 1) * 5 + 10;
  const estHeight = btnSize + 10;
  const pos = computeQuickActionsPosition(
    anchor,
    { width: estWidth, height: estHeight },
    viewport,
    chrome.toolbarTop + 8,
  );

  return (
    <>
      <style>{`
        @keyframes gcad-qa-in {
          from { opacity: 0; transform: scale(0.92) translateY(3px); }
          to { opacity: 1; transform: scale(1) translateY(0); }
        }
      `}</style>
      <div
        key={anchor.nonce}
        ref={pillRef}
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
          gap: 4,
          padding: 4,
          borderRadius: 12,
          border: `1px solid ${cssVar('border-strong')}`,
          background: cssVar('chrome'),
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          boxShadow: cssVar('shadow'),
          pointerEvents: 'auto',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          animation: 'gcad-qa-in 130ms ease-out',
        }}
      >
        {actions.map((tool, idx) => {
          const hovered = hoveredId === tool.id;
          const label = SHORT_LABELS[tool.id] ?? tool.label;
          return (
            <div key={tool.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {idx > 0 ? (
                <div
                  aria-hidden="true"
                  style={{
                    width: 1,
                    height: Math.round(btnSize * 0.56),
                    background: cssVar('divider'),
                    flexShrink: 0,
                  }}
                />
              ) : null}
              <button
                type="button"
                aria-label={label}
                title={label}
                onMouseEnter={() => setHoveredId(tool.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  hide();
                  startRegisteredTool(tool.id);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: btnSize,
                  height: btnSize,
                  padding: 0,
                  borderRadius: 8,
                  border: `1px solid ${hovered ? cssVar('accent-border') : 'transparent'}`,
                  background: hovered ? cssVar('accent-soft') : 'transparent',
                  color: toolTint(tool),
                  cursor: 'pointer',
                  transition: 'background 100ms ease, border-color 100ms ease, transform 100ms ease',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                {tool.icon}
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
