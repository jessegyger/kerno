import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Calculator, Check, GripHorizontal, Minus, RotateCcw } from 'lucide-react';
import { sketchTools, startRegisteredTool } from '../sketch/registry';
import { useSelectionStore } from '../session/selection';
import { cssVar } from './theme';
import { useT } from '../i18n';
import { TIMELINE_HEIGHT_PX } from './chromeLayout';
import { useHudErrorStore } from './hudErrorStore';
import { HudCloseButton } from './HudCloseButton';
import { HudWindowButton } from './HudWindowButton';
import { armTouchInput, getArmedTouchInput } from './dragInput';
import { useTouchKeysStore } from './touchKeysStore';
import { TrayPill, WindowTrayPortal } from './windowTray';
import { MaximizeGlyph, RestoreGlyph } from './windowGlyphs';
import {
  Z_SURFACE_BASE,
  raiseSurface,
  releaseSurface,
  setSurfaceRect,
  useSurfaceOverlapRects,
  useSurfaceZIndex,
} from './windowFocus';
import {
  hudAccent,
  hudCheckboxLabelStyle,
  hudFieldBoxStyle,
  hudInputStyle,
  hudModeBtnStyle,
  hudStatusPillStyle,
  hudStepsGroupStyle,
  type HudCategory,
} from './hudStyles';
import {
  type DockSize,
  type HudLayoutMode,
  type HudVariant,
  clampDockCoordinates,
  computeDockPlacement,
  defaultPanelDockSpec,
  defaultToolDockSpec,
  defaultToolDockSpecForTool,
  getDockBucket,
  inferHudLayoutFromCenter,
  maximizedPanelRect,
  specFromRect,
  useToolDockStore,
  useViewportRect,
} from './toolDockStore';

interface HudShellContextValue {
  layout: HudLayoutMode;
  category: HudCategory;
  isPhoneHorizontal: boolean;
  horizontalActionsHost?: HTMLDivElement | null;
  horizontalActionsRightExtendPx?: number;
}

const HudShellContext = createContext<HudShellContextValue>({
  layout: 'vertical',
  category: 'solid',
  isPhoneHorizontal: false,
  horizontalActionsHost: null,
  horizontalActionsRightExtendPx: 0,
});

export function useHudLayout(): HudLayoutMode {
  return useContext(HudShellContext).layout;
}

export function useHudCategory(): HudCategory {
  return useContext(HudShellContext).category;
}

export function useIsPhoneHorizontal(): boolean {
  return useContext(HudShellContext).isPhoneHorizontal;
}

export interface HudGalleryOverride {
  layout: HudLayoutMode;
  deviceKind: 'desktop' | 'tablet' | 'phone';
  isPhoneHorizontal: boolean;
  widthPx: number;
}

const HudGalleryOverrideContext = createContext<HudGalleryOverride | null>(null);

/** Renders real `<ToolHudShell>` components inline in `?hud-gallery` with authentic layout/device chrome. */
export function HudGalleryOverrideProvider({
  value,
  children,
}: {
  value: HudGalleryOverride;
  children: React.ReactNode;
}) {
  return (
    <HudGalleryOverrideContext.Provider value={value}>
      {children}
    </HudGalleryOverrideContext.Provider>
  );
}

/** Provides explicit layout/category context for standalone HUD previews (e.g. ?hud-gallery). */
export function HudShellContextProvider({
  layout,
  category,
  isPhoneHorizontal = false,
  children,
}: {
  layout: HudLayoutMode;
  category: HudCategory;
  isPhoneHorizontal?: boolean;
  children: React.ReactNode;
}) {
  return (
    <HudShellContext.Provider value={{ layout, category, isPhoneHorizontal }}>
      {children}
    </HudShellContext.Provider>
  );
}

const VERTICAL_ESTIMATED_WIDTH = 200;
const ESTIMATED_HORIZONTAL_WIDTH = 520;
const VERTICAL_DEFAULT_INPUT_PX = 72; // Fits ~10 characters such as 23456.1234
const PHONE_DEFAULT_INPUT_MIN_PX = 34; // Compact on portrait phones; expands as you type

export interface ToolHudShellProps {
  category: HudCategory;
  title: string;
  toolId?: string;
  /**
   * `tool` (default) is a command bar that follows the shared tool dock.
   * `panel` is a window (Variables, Performance, Appearance, Sketch Walker): it opens
   * away from the tools, keeps its own position and size, and has minimize/maximize.
   */
  variant?: HudVariant;
  icon?: React.ReactNode;
  as?: 'form' | 'div';
  onSubmit?: (e: React.FormEvent) => void;
  onReset?: () => void;
  onClose?: () => void;
  closeLabel?: string;
  closeTitle?: string;
  error?: string | null;
  errorActions?: React.ReactNode;
  dataTestId?: string;
  verticalWidth?: number;
  defaultHeight?: number;
  /** Let the panel height grow and shrink automatically to fit its contents instead of pinning a saved height. */
  autoHeight?: boolean;
  minWidth?: number;
  minHeight?: number;
  zIndex?: number;
  /** Keeps its own position separate from shared tool boxes. Implied by `variant="panel"`. */
  independentPosition?: boolean;
  /** Always renders with a top header and a vertical body. Implied by `variant="panel"`. */
  forceVertical?: boolean;
  /** Compact inline slot rendered inside the top header bar when docked full-width on portrait phones. */
  phoneHeaderSlot?: React.ReactNode;
  /** Optional compact badge/counter rendered right next to the title text on the left of the top header bar. */
  titleMeta?: React.ReactNode;
  /** Hide the touch numpad toggle on tools that have no numeric inputs (e.g. Mirror). */
  hideNumpad?: boolean;
  /** One-line status shown on this panel's pill while it is minimized. */
  minimizedSummary?: React.ReactNode;
  /** Optional override for the minimized pill's title text (pass "" to omit). */
  minimizedTitle?: string;
  /** Optional override for the minimized pill's icon. */
  minimizedIcon?: React.ReactNode;
  /** Optional override for the minimized pill's hover tooltip. */
  minimizedTooltip?: string;
  /** Marks the minimized pill with a finished check (Sketch Walker). */
  minimizedDone?: boolean;
  minimizedError?: boolean;
  children: React.ReactNode;
}

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const RESIZE_HANDLES: { edge: ResizeEdge; style: React.CSSProperties }[] = [
  { edge: 'n', style: { top: 0, left: 10, right: 10, height: 5, cursor: 'ns-resize' } },
  { edge: 's', style: { bottom: 0, left: 10, right: 10, height: 5, cursor: 'ns-resize' } },
  { edge: 'w', style: { left: 0, top: 10, bottom: 10, width: 5, cursor: 'ew-resize' } },
  { edge: 'e', style: { right: 0, top: 10, bottom: 10, width: 5, cursor: 'ew-resize' } },
  { edge: 'nw', style: { top: 0, left: 0, width: 12, height: 12, cursor: 'nwse-resize' } },
  { edge: 'ne', style: { top: 0, right: 0, width: 12, height: 12, cursor: 'nesw-resize' } },
  { edge: 'sw', style: { bottom: 0, left: 0, width: 12, height: 12, cursor: 'nesw-resize' } },
  { edge: 'se', style: { bottom: 0, right: 0, width: 12, height: 12, cursor: 'nwse-resize' } },
];

interface ActiveResizeState {
  edge: ResizeEdge;
  left: number;
  top: number;
  width: number;
  height: number;
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
  startW: number;
  startH: number;
  layout: HudLayoutMode;
}

interface ActiveDragState {
  left: number;
  top: number;
  layout: HudLayoutMode;
  grabOffsetX: number;
  grabOffsetY: number;
  grabFracX: number;
}

const HUD_SCROLL_CSS = `
.gcad-tool-hud-scroll {
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.35) transparent;
}
.gcad-tool-hud-scroll::-webkit-scrollbar {
  width: 5px;
  height: 5px;
}
.gcad-tool-hud-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.gcad-tool-hud-scroll::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.32);
  border-radius: 999px;
}
.gcad-tool-hud-scroll::-webkit-scrollbar-thumb:hover {
  background: rgba(148, 163, 184, 0.55);
}
.gcad-tool-hud-vertical .gcad-hud-actions > button {
  min-height: 30px;
}
.gcad-tool-hud-vertical .gcad-hud-steps {
  min-height: 30px;
}
.gcad-hud-title-icon svg {
  width: 14px;
  height: 14px;
  display: block;
}
.gcad-tool-hud-body:not(:has(.gcad-hud-actions)) {
  padding-bottom: 10px !important;
}
.gcad-hud-segmented-connected {
  display: inline-flex;
  align-items: stretch;
  gap: 0;
  border: 1px solid var(--gcad-border);
  border-radius: 6px;
  overflow: hidden;
  background: var(--gcad-section-bg);
}
.gcad-hud-segmented-connected > button {
  border: none !important;
  border-radius: 0 !important;
  margin: 0 !important;
  flex: 0 0 auto;
  white-space: nowrap;
  position: relative;
}
.gcad-tool-hud-vertical .gcad-hud-segmented-connected > button {
  flex: 1 0 auto;
  min-width: 0;
}
.gcad-hud-segmented-connected > button + button {
  border-left: 1px solid var(--gcad-border) !important;
}
.gcad-hud-segmented-connected > button[aria-pressed='true'] {
  box-shadow: inset 0 0 0 1px var(--gcad-hud-accent, var(--gcad-accent));
  z-index: 1;
}
.gcad-hud-tab {
  transition: background-color 120ms ease, color 120ms ease;
}
.gcad-hud-tab:hover:not([aria-selected='true']) {
  color: var(--gcad-text) !important;
  background: color-mix(in srgb, var(--gcad-chrome-inset) 55%, transparent) !important;
}
`;

export function ToolHudShell({
  category,
  title,
  toolId,
  variant = 'tool',
  icon,
  as = 'form',
  onSubmit,
  onReset,
  onClose,
  closeLabel = 'Close tool',
  closeTitle = 'Close (Esc)',
  error,
  errorActions,
  dataTestId,
  verticalWidth,
  defaultHeight,
  autoHeight = false,
  minWidth,
  minHeight,
  zIndex = Z_SURFACE_BASE,
  independentPosition = false,
  forceVertical = false,
  phoneHeaderSlot,
  titleMeta,
  hideNumpad = false,
  minimizedSummary,
  minimizedTitle,
  minimizedIcon,
  minimizedTooltip,
  minimizedDone = false,
  minimizedError = false,
  children,
}: ToolHudShellProps) {
  const t = useT();
  const localizedTitle = title;
  const effectiveCloseLabel = closeLabel === 'Close tool' ? t('chrA.hud.closeTool') : closeLabel;
  const effectiveCloseTitle = closeTitle === 'Close (Esc)' ? t('hud.closeTitle') : closeTitle;
  const layoutKey = toolId ?? title.toLowerCase();
  const setHudError = useHudErrorStore((s) => s.setHudError);
  const pulseHudError = useHudErrorStore((s) => s.pulseHudError);
  const [copiedHudError, setCopiedHudError] = useState(false);
  useEffect(() => {
    setHudError(layoutKey, error ?? null);
    return () => setHudError(layoutKey, null);
  }, [layoutKey, error, setHudError]);
  useEffect(() => {
    setCopiedHudError(false);
  }, [error]);
  const handleHudErrorClick = () => {
    pulseHudError();
    if (!error) return;
    void navigator.clipboard?.writeText(error).then(
      () => {
        setCopiedHudError(true);
        window.setTimeout(() => setCopiedHudError(false), 1200);
      },
      () => {},
    );
  };
  const galleryOverride = useContext(HudGalleryOverrideContext);
  const isPanel = variant === 'panel';
  // Panels and vertical-only tools (Hole, Thread) save their own position so moving them
  // never hijacks a bottom-center horizontal bar. When unmoved, vertical-only tools follow
  // a left/right global side dock, or default to upper-right if global tools are centered.
  const independent = independentPosition || isPanel || forceVertical;
  const forceVert = forceVertical || isPanel;
  const viewportRect = useViewportRect();
  const vw = galleryOverride ? galleryOverride.widthPx + 16 : viewportRect.width;
  const vh = galleryOverride ? 900 : viewportRect.height;
  const deviceKind = galleryOverride ? galleryOverride.deviceKind : viewportRect.deviceKind;
  const bucket = getDockBucket(vw, vh, deviceKind);
  const savedToolSpec = useToolDockStore((s) => s.toolDocks[layoutKey]?.[bucket]);
  const savedGlobalSpec = useToolDockStore((s) => s.docks[bucket]);
  const savedSize = useToolDockStore((s) => s.toolSizes[layoutKey]);
  const setDockForBucket = useToolDockStore((s) => s.setDockForBucket);
  const resetDockForBucket = useToolDockStore((s) => s.resetDockForBucket);
  const setToolDock = useToolDockStore((s) => s.setToolDock);
  const setToolSize = useToolDockStore((s) => s.setToolSize);
  const clearToolSize = useToolDockStore((s) => s.clearToolSize);
  const resetToolLayout = useToolDockStore((s) => s.resetToolLayout);

  const fallbackSpec = isPanel
    ? defaultPanelDockSpec(layoutKey, vw, vh, deviceKind)
    : forceVertical && savedGlobalSpec && savedGlobalSpec.anchorX !== 'center'
      ? savedGlobalSpec
      : (defaultToolDockSpecForTool(layoutKey, vw, vh, deviceKind) ??
        defaultToolDockSpec(vw, vh, deviceKind));
  const activeSpec = independent
    ? (savedToolSpec ?? fallbackSpec)
    : (savedGlobalSpec ?? fallbackSpec);

  const panelRef = useRef<HTMLElement | null>(null);
  const horizontalBodyRef = useRef<HTMLDivElement | null>(null);
  const [inlineActionsNode, setInlineActionsNode] = useState<HTMLDivElement | null>(null);
  const [horizontalActionsWrapped, setHorizontalActionsWrapped] = useState(false);
  const [measuredSize, setMeasuredSize] = useState<DockSize>({
    width: savedSize?.width ?? verticalWidth ?? VERTICAL_ESTIMATED_WIDTH,
    height: savedSize?.height ?? defaultHeight ?? 160,
  });
  const [needsYScroll, setNeedsYScroll] = useState(false);
  const [drag, setDrag] = useState<ActiveDragState | null>(null);
  const [resize, setResize] = useState<ActiveResizeState | null>(null);
  // Panels only. A tool bar has no window chrome to minimize or maximize.
  // Minimized state persists across page reloads in useToolDockStore.
  const minimized = useToolDockStore((s) => !!s.panelMinimized[layoutKey]);
  const setPanelMinimized = useToolDockStore((s) => s.setPanelMinimized);
  const [maximized, setMaximized] = useState(false);
  const panelMinimized = isPanel && minimized;
  const panelMaximized = isPanel && maximized;
  const restorePanel = () => setPanelMinimized(layoutKey, false);
  const setMinimized = (next: boolean) => setPanelMinimized(layoutKey, next);
  const toggleMaximized = () => setMaximized((value) => !value);
  const surfaceId = `${variant}:${layoutKey}`;
  const surfaceZ = useSurfaceZIndex(surfaceId, zIndex);
  const overlapRects = useSurfaceOverlapRects(surfaceId, zIndex);
  const raiseThisWindow = () => raiseSurface(surfaceId);
  const handleRootPointerDownCapture = (e: React.PointerEvent<HTMLElement>) => {
    raiseThisWindow();
    if (e.pointerType !== 'touch') return;
    const activeEl = document.activeElement;
    if (
      !(activeEl instanceof HTMLTextAreaElement) &&
      !(activeEl instanceof HTMLInputElement && activeEl.type !== 'checkbox' && activeEl.type !== 'radio')
    ) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('[data-keep-input-focus]')) return;
    const btn = target.closest('button');
    const isCheckbox =
      (target instanceof HTMLInputElement && target.type === 'checkbox') ||
      !!target.closest('label')?.querySelector('input[type="checkbox"]');
    if (!btn && !isCheckbox) return;
    activeEl.blur();
  };

  // The newest window is in front; a restored window comes back to the front.
  useLayoutEffect(() => {
    if (panelMinimized) {
      releaseSurface(surfaceId);
      return;
    }
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId, panelMinimized]);

  useLayoutEffect(() => {
    if (panelMinimized) {
      setSurfaceRect(surfaceId, null, zIndex);
      return;
    }
    const el = panelRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      const maxH = Math.max(120, vh - 56);
      const tall = el.scrollHeight > maxH + 2;
      setNeedsYScroll((prev) => (prev === tall ? prev : tall));
      if (w > 0 && h > 0) {
        setMeasuredSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
        setSurfaceRect(
          surfaceId,
          { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
          zIndex,
        );
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    vw,
    vh,
    bucket,
    drag?.left,
    drag?.top,
    drag?.layout,
    resize?.left,
    resize?.top,
    resize?.width,
    resize?.height,
    panelMinimized,
    panelMaximized,
    surfaceId,
    zIndex,
    activeSpec.anchorX,
    activeSpec.anchorY,
    activeSpec.offsetX,
    activeSpec.offsetY,
  ]);

  // A resized panel pins from its stored size, so restoring from minimize/maximize does
  // not place it for one frame using the height of its title bar.
  const placed = computeDockPlacement(
    activeSpec,
    isPanel && savedSize ? savedSize : measuredSize,
    vw,
    vh,
  );
  const maxRect = isPanel ? maximizedPanelRect(vw, vh) : null;
  const effectiveLayout: HudLayoutMode = forceVert
    ? 'vertical'
    : galleryOverride
      ? galleryOverride.layout
      : drag
        ? drag.layout
        : resize
          ? resize.layout
          : placed.layout;

  useEffect(() => {
    if (!drag) return;
    const onPointerMove = (e: PointerEvent) => {
      const el = panelRef.current;
      const rect = el?.getBoundingClientRect();
      const curW = rect && rect.width > 0 ? rect.width : measuredSize.width;
      const curH = rect && rect.height > 0 ? rect.height : measuredSize.height;

      // Use the pointer's own (clientX, clientY) rather than the panel's changing centerY:
      // a vertical HUD (380px) vs horizontal HUD (44px) shifts `top + curH / 2` by ~168px
      // across the 72% threshold, which caused a 60fps flicker loop while dragging!
      const nextLayout = forceVert
        ? 'vertical'
        : inferHudLayoutFromCenter(e.clientX, e.clientY, vw, vh);

      let nextGrabOffsetX = drag.grabOffsetX;
      let nextW = curW;
      let nextH = curH;
      if (nextLayout !== drag.layout) {
        if (savedSize && !isPanel) clearToolSize(layoutKey);
        nextW =
          nextLayout === 'vertical'
            ? Math.min(verticalWidth ?? VERTICAL_ESTIMATED_WIDTH, vw - 16)
            : Math.min(ESTIMATED_HORIZONTAL_WIDTH, vw - 16);
        nextH = nextLayout === 'vertical' ? Math.max(curH, 160) : 48;
        nextGrabOffsetX = Math.round(nextW * drag.grabFracX);
      }

      const nextLeftRaw = e.clientX - nextGrabOffsetX;
      const nextTopRaw = e.clientY - drag.grabOffsetY;
      const clamped = clampDockCoordinates(nextLeftRaw, nextTopRaw, nextW, nextH, vw, vh);

      setDrag({
        left: clamped.left,
        top: clamped.top,
        layout: nextLayout,
        grabOffsetX: nextGrabOffsetX,
        grabOffsetY: drag.grabOffsetY,
        grabFracX: drag.grabFracX,
      });
    };

    const finishDrag = () => {
      setDrag((current) => {
        if (!current) return null;
        const el = panelRef.current;
        const rect = el?.getBoundingClientRect();
        const size: DockSize = {
          width: rect && rect.width > 0 ? Math.round(rect.width) : measuredSize.width,
          height: rect && rect.height > 0 ? Math.round(rect.height) : measuredSize.height,
        };
        const clamped = clampDockCoordinates(current.left, current.top, size.width, size.height, vw, vh);
        const spec = specFromRect(clamped.left, clamped.top, size, vw, vh);
        // Honor the layout the user saw on release (pointer-based), snapping centered horizontal bars cleanly
        if (!forceVert && current.layout === 'horizontal' && spec.layoutHint !== 'horizontal') {
          spec.layoutHint = 'horizontal';
          spec.anchorX = 'center';
          spec.offsetX = 0;
        }
        if (independent) {
          setToolDock(layoutKey, bucket, spec);
        } else {
          setDockForBucket(bucket, spec);
        }
        return null;
      });
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
  }, [drag, measuredSize.height, measuredSize.width, vw, vh, bucket, layoutKey, savedSize, verticalWidth, independent, forceVert, setToolDock, setDockForBucket]);

  useEffect(() => {
    if (!resize) return;
    const minW = Math.max(150, minWidth ?? 168);
    const minH = Math.max(44, minHeight ?? (resize.layout === 'vertical' ? 96 : 44));
    const maxW = Math.max(minW, vw - 16);
    const maxH = Math.max(minH, vh - 56);

    const onPointerMove = (e: PointerEvent) => {
      const dx = e.clientX - resize.startX;
      const dy = e.clientY - resize.startY;
      let left = resize.startLeft;
      let top = resize.startTop;
      let width = resize.startW;
      let height = resize.startH;
      const right = resize.startLeft + resize.startW;
      const bottom = resize.startTop + resize.startH;

      if (resize.edge.includes('e')) {
        width = Math.min(maxW, Math.max(minW, resize.startW + dx));
      }
      if (resize.edge.includes('s')) {
        height = Math.min(maxH, Math.max(minH, resize.startH + dy));
      }
      if (resize.edge.includes('w')) {
        const clampedLeft = Math.max(8, Math.min(right - minW, resize.startLeft + dx));
        width = Math.min(maxW, right - clampedLeft);
        left = right - width;
      }
      if (resize.edge.includes('n')) {
        const clampedTop = Math.max(8, Math.min(bottom - minH, resize.startTop + dy));
        height = Math.min(maxH, bottom - clampedTop);
        top = bottom - height;
      }
      const clampedPos = clampDockCoordinates(left, top, width, height, vw, vh);
      setResize((prev) =>
        prev
          ? {
              ...prev,
              left: clampedPos.left,
              top: clampedPos.top,
              width: Math.round(width),
              height: Math.round(height),
            }
          : null,
      );
    };

    const finishResize = () => {
      setResize((current) => {
        if (!current) return null;
        const size: DockSize = { width: Math.round(current.width), height: Math.round(current.height) };
        const clamped = clampDockCoordinates(current.left, current.top, size.width, size.height, vw, vh);
        const spec = specFromRect(clamped.left, clamped.top, size, vw, vh);
        // Preserve the layout mode the user was resizing in
        spec.layoutHint = current.layout;
        if (isPanel || vw >= 540) {
          setToolSize(layoutKey, size);
        }
        if (independent) {
          setToolDock(layoutKey, bucket, spec);
        } else {
          setDockForBucket(bucket, spec);
        }
        return null;
      });
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishResize);
      window.removeEventListener('pointercancel', finishResize);
    };
  }, [resize, vw, vh, bucket, layoutKey, minWidth, minHeight, independent, setToolDock, setDockForBucket, setToolSize]);

  const handleResizeStart = (edge: ResizeEdge, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (panelMinimized || panelMaximized) return;
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    e.preventDefault();
    e.stopPropagation();
    setResize({
      edge,
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      startX: e.clientX,
      startY: e.clientY,
      startLeft: Math.round(rect.left),
      startTop: Math.round(rect.top),
      startW: Math.round(rect.width),
      startH: Math.round(rect.height),
      layout: effectiveLayout,
    });
  };

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // A maximized panel is pinned to the screen until it is restored.
    if (panelMaximized) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a')) return;
    const el = panelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    e.preventDefault();
    e.stopPropagation();
    const grabOffsetX = e.clientX - rect.left;
    const grabOffsetY = e.clientY - rect.top;
    const grabFracX = Math.min(0.92, Math.max(0.08, grabOffsetX / Math.max(1, rect.width)));
    setDrag({
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      layout: placed.layout,
      grabOffsetX,
      grabOffsetY,
      grabFracX,
    });
  };

  const numpadOpen = useTouchKeysStore((s) => s.numpadOpen);
  const accent = hudAccent(category);
  const isVertical = effectiveLayout === 'vertical';
  const isPhoneHorizontal = forceVert
    ? false
    : galleryOverride
      ? galleryOverride.isPhoneHorizontal
      : !isVertical && vw < 540;
  const hasTopHeaderBar = isPanel || isVertical || isPhoneHorizontal;

  // Reset wrapped-actions latch whenever the tool or available width changes
  useLayoutEffect(() => {
    setHorizontalActionsWrapped(false);
  }, [layoutKey, vw, galleryOverride?.widthPx, resize?.width, savedSize?.width, hasTopHeaderBar]);

  // Detect when horizontal bar controls wrap onto 2+ rows so Cancel/OK portals to a
  // full-width bottom-right row directly underneath Reset/Close (zero extra top bar!).
  useLayoutEffect(() => {
    if (panelMinimized || hasTopHeaderBar || horizontalActionsWrapped) return;
    const bodyEl = horizontalBodyRef.current;
    if (!bodyEl) return;
    const check = () => {
      if (bodyEl.offsetHeight > 46) {
        setHorizontalActionsWrapped(true);
      }
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(bodyEl);
    return () => ro.disconnect();
  }, [panelMinimized, hasTopHeaderBar, horizontalActionsWrapped]);

  const resolvedIcon =
    icon ?? (toolId ? sketchTools().find((t) => t.id === toolId)?.icon ?? null : null);

  // A minimized panel lives in the bottom tray as a pill until it is clicked.
  if (panelMinimized) {
    return (
      <WindowTrayPortal>
        <TrayPill
          title={minimizedTitle !== undefined ? minimizedTitle : title}
          detail={minimizedSummary}
          icon={minimizedIcon !== undefined ? minimizedIcon : resolvedIcon}
          accent={accent}
          done={minimizedDone}
          error={minimizedError}
          onRestore={restorePanel}
          onClose={onClose}
          restoreLabel={title}
          pillTitle={minimizedTooltip}
        />
      </WindowTrayPortal>
    );
  }

  // Edge-pinned CSS coordinates ensure any tool expansion grows inward toward the viewport center
  // rather than overflowing past a screen edge.
  const positionStyle: React.CSSProperties =
    drag
      ? { left: drag.left, top: drag.top }
      : resize
        ? { left: resize.left, top: resize.top }
        : panelMaximized && maxRect
          ? { left: maxRect.left, top: maxRect.top }
          : {
              ...(placed.pinX === 'right'
                ? { right: placed.right, left: 'auto' }
                : placed.pinX === 'center'
                  ? (() => {
                      const maxShift = Math.max(0, Math.floor((vw - measuredSize.width) / 2 - 8));
                      const clampedOffset = Math.max(-maxShift, Math.min(maxShift, activeSpec.offsetX));
                      return {
                        left: '50%',
                        transform: clampedOffset
                          ? `translateX(calc(-50% + ${clampedOffset}px))`
                          : 'translateX(-50%)',
                      };
                    })()
                  : { left: placed.left }),
              ...(placed.pinY === 'bottom'
                ? { bottom: placed.bottom, top: 'auto' }
                : { top: placed.top }),
            };

  const isCompactLandscape = isVertical && !isPanel && vh < 500;
  const compactLandscapeMaxW = Math.min(256, Math.max(200, Math.round(vw * 0.42)));

  const effectiveSavedWidth =
    !isPanel && isPhoneHorizontal
      ? undefined
      : isVertical && !isPanel && savedSize?.width !== undefined
        ? Math.min(savedSize.width, isCompactLandscape ? compactLandscapeMaxW : 296)
        : isCompactLandscape && savedSize?.width !== undefined
          ? Math.min(savedSize.width, compactLandscapeMaxW)
          : savedSize?.width;

  const explicitWidth =
    panelMaximized && maxRect
      ? maxRect.width
      : (resize?.width ?? effectiveSavedWidth ?? (isVertical || isPanel ? verticalWidth : undefined));
  // Command tool bars (`variant="tool"`) grow and shrink dynamically with their options
  // (e.g. Extrude Push/Pull vs Sketch Extrude vs 2-Sides), so never pin them to a stale
  // saved height that clips the OK button when there is room below. Only `variant="panel"`
  // windows remember a fixed height.
  const explicitHeight =
    panelMaximized && maxRect
      ? maxRect.height
      : autoHeight || !isPanel
        ? resize?.height
        : (resize?.height ?? savedSize?.height ?? defaultHeight);

  const availableMaxHeight =
    !panelMaximized && !drag && !resize && placed.pinY === 'top'
      ? Math.max(150, vh - placed.top - TIMELINE_HEIGHT_PX - 10)
      : Math.max(150, vh - 56);

  const galleryVertWidth = verticalWidth ?? (forceVert ? undefined : galleryOverride?.widthPx);

  const containerStyle: React.CSSProperties = {
    position: galleryOverride ? 'relative' : 'fixed',
    ...(galleryOverride ? {} : positionStyle),
    zIndex: galleryOverride ? 1 : surfaceZ,
    display: 'flex',
    flexDirection: 'column',
    flexWrap: 'nowrap',
    alignItems: 'stretch',
    justifyContent: 'flex-start',
    gap: isVertical ? 0 : isPhoneHorizontal ? 5 : 4,
    width: galleryOverride
      ? isVertical
        ? (galleryVertWidth ?? 'max-content')
        : isPhoneHorizontal
          ? galleryOverride.widthPx
          : 'max-content'
      : explicitWidth
        ? Math.min(explicitWidth, vw - 16)
        : 'max-content',
    height: explicitHeight ? Math.min(explicitHeight, availableMaxHeight) : undefined,
    minWidth:
      galleryOverride
        ? isVertical
          ? (galleryVertWidth ?? minWidth ?? 176)
          : isPhoneHorizontal
            ? galleryOverride.widthPx
            : undefined
        : isPanel && minWidth !== undefined
          ? Math.min(minWidth, Math.max(120, vw - 16))
          : minWidth ?? (isVertical ? 176 : undefined),
    minHeight,
    maxWidth: galleryOverride
      ? isVertical
        ? (galleryVertWidth ?? 360)
        : galleryOverride.widthPx
      : resize?.width
        ? 'calc(100vw - 16px)'
        : isCompactLandscape
          ? `${compactLandscapeMaxW}px`
          : explicitWidth
            ? 'calc(100vw - 16px)'
            : isVertical
              ? 'min(296px, calc(100vw - 16px))'
              : 'calc(100vw - 16px)',
    maxHeight: galleryOverride ? 'none' : availableMaxHeight,
    overflowX: 'hidden',
    overflowY: isVertical ? 'hidden' : !explicitHeight && needsYScroll ? 'auto' : 'hidden',
    padding: isVertical ? 0 : isPhoneHorizontal ? '0 0 6px 0' : '6px 8px 6px 10px',
    background: cssVar('chrome-inset'),
    border: `1px solid ${cssVar('border')}`,
    borderRadius: 10,
    boxShadow: cssVar('shadow'),
    color: cssVar('text'),
    transition: drag || resize ? 'none' : 'border-color 0.15s ease',
    boxSizing: 'border-box',
  };

  const headerStyle: React.CSSProperties = hasTopHeaderBar
    ? {
        position: !isVertical && !explicitHeight && needsYScroll ? 'sticky' : 'relative',
        top: !isVertical && !explicitHeight && needsYScroll ? 0 : undefined,
        zIndex: !isVertical && !explicitHeight && needsYScroll ? 3 : 1,
        backgroundColor: cssVar('chrome-inset'),
        backgroundImage: `linear-gradient(${cssVar('section-bg')}, ${cssVar('section-bg')})`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        minWidth: 0,
        padding: isPhoneHorizontal ? '4px 6px 4px 8px' : '8px 8px 7px 10px',
        borderBottom: `1px solid ${cssVar('border')}`,
        cursor: drag ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none',
        flexShrink: 0,
      }
    : {
        position: 'relative',
        zIndex: 1,
        display: 'inline-flex',
        alignItems: 'center',
        minHeight: 32,
        gap: 5,
        paddingRight: 4,
        minWidth: 0,
        overflow: 'hidden',
        cursor: drag ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none',
        flex: '0 0 auto',
      };

  // The title takes the room that is left and ellipsizes. The window buttons keep their
  // width, so a long title can never paint over the close / minimize / maximize controls.
  const titleWrapStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
    overflow: 'hidden',
    flex: hasTopHeaderBar && !(isPhoneHorizontal && phoneHeaderSlot) ? '1 1 auto' : '0 1 auto',
  };

  const bodyStyle: React.CSSProperties = isVertical
    ? {
        position: 'relative',
        zIndex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 9,
        padding: '8px 9px 0 9px',
        flex: '1 1 auto',
        minHeight: 0,
        overflowX: 'hidden',
        overflowY: 'auto',
      }
    : {
        position: 'relative',
        zIndex: 1,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        alignContent: 'flex-start',
        justifyContent: 'flex-start',
        gap: isPhoneHorizontal ? '5px 8px' : 6,
        padding: isPhoneHorizontal ? '0 7px' : 0,
        minWidth: 0,
        flex: '1 1 auto',
      };

  const showToolNumpadBtn = !isPanel && !hideNumpad && deviceKind !== 'desktop';
  const handleToggleToolNumpad = () => {
    const store = useTouchKeysStore.getState();
    const opening = !store.numpadOpen;
    const panel = panelRef.current;
    if (opening && panel) {
      const r = panel.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        store.setNumpadAnchorRect({ left: r.left, top: r.top, width: r.width, height: r.height });
      }
      const armed = getArmedTouchInput();
      const targetInPanel = armed && panel.contains(armed) ? armed : null;
      const firstInput =
        targetInPanel ??
        Array.from(panel.querySelectorAll<HTMLInputElement>('input')).find((inp) => {
          if (inp.disabled || inp.readOnly) return false;
          const t = (inp.type || 'text').toLowerCase();
          if (t !== 'text' && t !== 'number' && t !== 'search') return false;
          const box = inp.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        }) ??
        null;
      if (firstInput) {
        armTouchInput(firstInput, 'select');
      }
    }
    store.setNumpadOpen(opening);
  };

  const numpadToggleButton = showToolNumpadBtn ? (
    <HudWindowButton
      ariaLabel={numpadOpen ? t('chrA.hud.hideNumpad') : t('chrA.hud.showNumpad')}
      title={numpadOpen ? t('chrA.hud.hideNumpad') : t('chrA.hud.openNumpad')}
      pressed={numpadOpen}
      keepInputFocus
      onClick={handleToggleToolNumpad}
    >
      <Calculator size={13} />
    </HudWindowButton>
  ) : null;

  const isRegisteredTool =
    !isPanel && toolId ? sketchTools().some((t) => t.id === toolId) : false;
  const canResetTool =
    !isPanel && Boolean(onReset || (onClose && isRegisteredTool && !/^edit\b/i.test(title)));
  const handleResetTool = () => {
    if (onReset) {
      onReset();
      return;
    }
    if (!onClose || !toolId) return;
    onClose();
    useSelectionStore.getState().clear();
    window.setTimeout(() => {
      startRegisteredTool(toolId);
    }, 0);
  };
  const resetToolButton = canResetTool ? (
    <HudWindowButton
      ariaLabel={`${t('common.reset')} ${localizedTitle}`}
      title={t('hud.resetTitle')}
      onClick={handleResetTool}
    >
      <RotateCcw size={13} />
    </HudWindowButton>
  ) : null;

  const horizontalRightUtilityCount =
    (showToolNumpadBtn ? 1 : 0) + (canResetTool ? 1 : 0) + (error ? 1 : 0);
  const horizontalRightExtendPx =
    !hasTopHeaderBar && horizontalActionsWrapped && horizontalRightUtilityCount > 0
      ? horizontalRightUtilityCount * 28 + Math.max(0, horizontalRightUtilityCount - 1) * 4 + 8
      : 0;

  const content = (
    <HudShellContext.Provider
      value={{
        layout: effectiveLayout,
        category,
        isPhoneHorizontal,
        horizontalActionsHost: !hasTopHeaderBar && !horizontalActionsWrapped ? inlineActionsNode : null,
        horizontalActionsRightExtendPx: horizontalRightExtendPx,
      }}
    >
      <style>{HUD_SCROLL_CSS}</style>
      {overlapRects.map((rect, idx) => (
        <div
          key={idx}
          aria-hidden="true"
          data-overlap-mask="true"
          style={{
            position: 'absolute',
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            background: cssVar('surface-solid'),
            pointerEvents: 'none',
            zIndex: 0,
          }}
        />
      ))}
      {hasTopHeaderBar ? (
        <>
          <div
            onPointerDown={handleDragStart}
            onDoubleClick={() => {
              // Panels behave like windows: double-click the grab bar maximizes or restores.
              if (isPanel) {
                toggleMaximized();
                return;
              }
              resetToolLayout(layoutKey, bucket);
              if (!independent) resetDockForBucket(bucket);
            }}
            title={
              panelMaximized
                ? t('hud.maximizedHint')
                : isPanel
                  ? t('hud.dragPanelHint')
                  : t('hud.dragHint')
            }
            style={headerStyle}
          >
            <span style={titleWrapStyle}>
              <GripHorizontal
                size={12}
                style={{ color: cssVar('text-muted'), opacity: 0.75, flexShrink: 0 }}
                aria-hidden="true"
              />
              {resolvedIcon ? (
                <span
                  className="gcad-hud-title-icon"
                  aria-hidden="true"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: accent,
                    flexShrink: 0,
                  }}
                >
                  {resolvedIcon}
                </span>
              ) : null}
              <strong
                title={localizedTitle}
                style={{
                  minWidth: 0,
                  flex: '0 1 auto',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontSize: 10.5,
                  letterSpacing: '0.07em',
                  textTransform: 'uppercase',
                  color: accent,
                }}
              >
                {localizedTitle}
              </strong>
              {titleMeta ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                  {titleMeta}
                </span>
              ) : null}
              {error ? (
                <span
                  role="alert"
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, marginLeft: 2 }}
                >
                  <button
                    type="button"
                    onClick={handleHudErrorClick}
                    title={copiedHudError ? t('chrA.hud.copiedError') : t('chrA.hud.errorClickCopy', { error })}
                    aria-label={copiedHudError ? t('chrA.hud.copiedError') : t('chrA.hud.copyError')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      padding: '1px 6px',
                      borderRadius: 999,
                      border: `1px solid ${cssVar('danger-border')}`,
                      background: cssVar('danger-soft'),
                      color: cssVar('danger'),
                      fontSize: 10,
                      fontWeight: 600,
                      lineHeight: 1.25,
                      cursor: 'pointer',
                    }}
                  >
                    {copiedHudError ? (
                      <>
                        <Check size={10} strokeWidth={2.4} />
                        <span>{t('common.copied')}</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle size={10} strokeWidth={2.2} />
                        <span>{t('common.error')}</span>
                      </>
                    )}
                  </button>
                  {errorActions}
                </span>
              ) : null}
            </span>
            {isPhoneHorizontal && phoneHeaderSlot ? (
              <span
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, marginRight: 'auto' }}
              >
                {phoneHeaderSlot}
              </span>
            ) : null}
            <span
              onDoubleClick={(e) => e.stopPropagation()}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
            >
              {numpadToggleButton}
              {isPanel ? (
                <>
                  <HudWindowButton
                    ariaLabel={t('chrA.hud.minimizeWindow')}
                    title={t('hud.minimize')}
                    onClick={() => setMinimized(true)}
                  >
                    <Minus size={14} />
                  </HudWindowButton>
                  <HudWindowButton
                    ariaLabel={panelMaximized ? t('hud.restore') : t('hud.maximize')}
                    title={panelMaximized ? t('hud.restore') : t('hud.maximize')}
                    pressed={panelMaximized}
                    onClick={toggleMaximized}
                  >
                    {panelMaximized ? <RestoreGlyph size={13} /> : <MaximizeGlyph size={13} />}
                  </HudWindowButton>
                </>
              ) : null}
              {resetToolButton}
              {!isPhoneHorizontal && onClose ? (
                <HudCloseButton onClick={onClose} title={effectiveCloseTitle} ariaLabel={effectiveCloseLabel} />
              ) : null}
            </span>
          </div>

          <div className={isVertical ? 'gcad-tool-hud-scroll gcad-tool-hud-body' : undefined} style={bodyStyle}>
            {children}
          </div>
        </>
      ) : (
        <>
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 8,
              width: '100%',
              minWidth: 0,
            }}
          >
            <div ref={horizontalBodyRef} style={bodyStyle}>
              <div
                onPointerDown={handleDragStart}
                onDoubleClick={() => {
                  resetToolLayout(layoutKey, bucket);
                  if (!independent) resetDockForBucket(bucket);
                }}
                title={t('hud.dragHint')}
                style={headerStyle}
              >
                <span style={titleWrapStyle}>
                  <GripHorizontal
                    size={12}
                    style={{ color: cssVar('text-muted'), opacity: 0.75, flexShrink: 0 }}
                    aria-hidden="true"
                  />
                  {resolvedIcon ? (
                    <span
                      className="gcad-hud-title-icon"
                      aria-hidden="true"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: accent,
                        flexShrink: 0,
                      }}
                    >
                      {resolvedIcon}
                    </span>
                  ) : null}
                  <strong
                    title={localizedTitle}
                    style={{
                      minWidth: 0,
                      maxWidth: 112,
                      flex: '0 1 auto',
                      whiteSpace: 'normal',
                      lineHeight: 1.12,
                      fontSize: 10,
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                      color: accent,
                    }}
                  >
                    {localizedTitle}
                  </strong>
                  {titleMeta ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                      {titleMeta}
                    </span>
                  ) : null}
                </span>
              </div>
              {children}
            </div>

            <span
              onDoubleClick={(e) => e.stopPropagation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                minHeight: 32,
                gap: 4,
                flexShrink: 0,
              }}
            >
              {error ? (
                <span
                  role="alert"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}
                >
                  <button
                    type="button"
                    onClick={handleHudErrorClick}
                    title={copiedHudError ? t('chrA.hud.copiedError') : t('chrA.hud.errorClickCopy', { error })}
                    aria-label={copiedHudError ? t('chrA.hud.copiedError') : t('chrA.hud.copyError')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 3,
                      borderRadius: 999,
                      border: `1px solid ${cssVar('danger-border')}`,
                      background: cssVar('danger-soft'),
                      color: cssVar('danger'),
                      cursor: 'pointer',
                    }}
                  >
                    {copiedHudError ? <Check size={11} strokeWidth={2.4} /> : <AlertTriangle size={11} strokeWidth={2.2} />}
                  </button>
                  {errorActions}
                </span>
              ) : null}
              {numpadToggleButton}
              {resetToolButton}
              <div
                ref={setInlineActionsNode}
                style={{
                  display: horizontalActionsWrapped ? 'none' : 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  marginLeft: 2,
                }}
              />
            </span>
          </div>
        </>
      )}

      {!panelMaximized
        ? RESIZE_HANDLES.map(({ edge, style }) => (
            <div
              key={edge}
              data-resize-edge={edge}
              onPointerDown={(e) => handleResizeStart(edge, e)}
              style={{
                position: 'absolute',
                zIndex: 5,
                touchAction: 'none',
                ...style,
              }}
            />
          ))
        : null}
      {!panelMaximized ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            right: 3,
            bottom: 3,
            width: 7,
            height: 7,
            borderRight: `1.5px solid ${cssVar('border-strong')}`,
            borderBottom: `1.5px solid ${cssVar('border-strong')}`,
            borderBottomRightRadius: 2,
            opacity: 0.65,
            pointerEvents: 'none',
          }}
        />
      ) : null}
    </HudShellContext.Provider>
  );

  const setRef = (node: HTMLElement | null) => {
    panelRef.current = node;
  };

  const shellClass = isVertical ? 'gcad-tool-hud-scroll gcad-tool-hud-vertical' : 'gcad-tool-hud-scroll';

  if (as === 'div') {
    return (
      <div
        ref={setRef}
        className={shellClass}
        data-testid={dataTestId}
        data-window-variant={isPanel ? 'panel' : 'tool'}
        data-maximized={panelMaximized ? 'true' : undefined}
        onPointerDownCapture={handleRootPointerDownCapture}
        onFocusCapture={raiseThisWindow}
        style={containerStyle}
      >
        {content}
      </div>
    );
  }

  return (
    <form
      ref={setRef}
      className={shellClass}
      data-testid={dataTestId}
      data-window-variant={isPanel ? 'panel' : 'tool'}
      data-maximized={panelMaximized ? 'true' : undefined}
      onPointerDownCapture={handleRootPointerDownCapture}
      onFocusCapture={raiseThisWindow}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.(e);
      }}
      style={containerStyle}
    >
      {content}
    </form>
  );
}

/**
 * Compact labeled input/control row.
 * - Vertical card: tight space-between row (`label` + compact control) with no bloated fixed left track.
 * - Horizontal bar: inline group.
 */
export function HudField({
  label,
  title,
  hideLabelInHorizontal = false,
  hideLabelInVertical = false,
  alignTop = false,
  children,
}: {
  label: string;
  title?: string;
  hideLabelInHorizontal?: boolean;
  hideLabelInVertical?: boolean;
  alignTop?: boolean;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const showLabel = isVertical ? !hideLabelInVertical : !hideLabelInHorizontal;
  return (
    <div
      title={title}
      style={
        isVertical
          ? {
              display: 'flex',
              alignItems: alignTop ? 'flex-start' : 'center',
              justifyContent: showLabel ? 'space-between' : 'stretch',
              gap: 8,
              width: '100%',
            }
          : {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              flexShrink: 0,
            }
      }
    >
      {showLabel ? (
        <span
          style={{
            fontSize: 11,
            fontWeight: 500,
            color: cssVar('text-muted'),
            lineHeight: 1.25,
            paddingTop: isVertical && alignTop ? 5 : 0,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {label}
        </span>
      ) : null}
      <div
        style={
          isVertical
            ? {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                flex: showLabel ? '0 0 auto' : '1 1 auto',
                minWidth: 0,
              }
            : { display: 'contents' }
        }
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Atomic non-wrapping pair of closely related controls (e.g., distance input + Flip button).
 */
export function HudPair({
  gap = 5,
  fullWidthInVertical = false,
  children,
}: {
  gap?: number;
  fullWidthInVertical?: boolean;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'nowrap',
        gap,
        width: layout === 'vertical' && fullWidthInVertical ? '100%' : 'auto',
        minWidth: 0,
      }}
    >
      {children}
    </div>
  );
}

export interface HudTabItem {
  id: string;
  label: string;
  count?: number;
  title?: string;
}

/**
 * Connected folder-tab strip for top-level mode switching inside a tool HUD.
 * - Vertical card: spans edge-to-edge under the header; the active tab merges directly
 *   into the body surface below with no bottom border and a 2px accent top cap.
 * - Horizontal bar: compact inline connected tab strip with accent underline.
 */
export function HudTabs({
  tabs,
  activeId,
  onChange,
  ariaLabel,
}: {
  tabs: readonly HudTabItem[];
  activeId: string;
  onChange: (id: string) => void;
  ariaLabel: string;
}) {
  const layout = useHudLayout();
  const category = useHudCategory();
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent(category);

  if (layout === 'vertical') {
    return (
      <div
        role="tablist"
        aria-label={ariaLabel}
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 3,
          margin: '-8px -9px 1px -9px',
          padding: '6px 8px 0 8px',
          background: cssVar('chrome-inset'),
          borderBottom: `1px solid ${cssVar('border')}`,
        }}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={tab.title}
              className="gcad-hud-tab"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChange(tab.id)}
              style={{
                flex: '1 1 0%',
                minWidth: 0,
                height: 29,
                padding: '0 6px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                borderRadius: '6px 6px 0 0',
                borderTop: `1px solid ${active ? cssVar('border') : 'transparent'}`,
                borderLeft: `1px solid ${active ? cssVar('border') : 'transparent'}`,
                borderRight: `1px solid ${active ? cssVar('border') : 'transparent'}`,
                borderBottom: active ? `1px solid ${cssVar('chrome-inset')}` : '1px solid transparent',
                marginBottom: active ? -1 : 0,
                backgroundColor: active ? cssVar('chrome-inset') : 'transparent',
                backgroundImage: active
                  ? `linear-gradient(${cssVar('section-bg')}, ${cssVar('section-bg')})`
                  : undefined,
                boxShadow: active ? `inset 0 2px 0 ${accent}` : 'none',
                color: active ? accent : cssVar('text-muted'),
                fontSize: 11.5,
                fontWeight: active ? 650 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              <span>{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 ? (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    opacity: active ? 0.9 : 0.7,
                  }}
                >
                  ({tab.count})
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'stretch',
        gap: 0,
        border: `1px solid ${cssVar('border')}`,
        borderRadius: 6,
        overflow: 'hidden',
        background: cssVar('chrome-inset'),
        flexShrink: 0,
      }}
    >
      {tabs.map((tab, idx) => {
        const active = tab.id === activeId;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            title={tab.title}
            className="gcad-hud-tab"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChange(tab.id)}
            style={{
              height: isPhoneHorizontal ? 24 : 26,
              padding: isPhoneHorizontal ? '0 7px' : '0 8px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              border: 'none',
              borderLeft: idx > 0 ? `1px solid ${cssVar('border')}` : 'none',
              backgroundColor: active ? cssVar('chrome-inset') : 'transparent',
              backgroundImage: active
                ? `linear-gradient(${cssVar('section-bg')}, ${cssVar('section-bg')})`
                : undefined,
              boxShadow: active ? `inset 0 -2px 0 ${accent}` : 'none',
              color: active ? accent : cssVar('text-muted'),
              fontSize: isPhoneHorizontal ? 11 : 11.5,
              fontWeight: active ? 650 : 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <span>{tab.label}</span>
            {typeof tab.count === 'number' && tab.count > 0 ? (
              <span style={{ fontSize: 10, fontWeight: 600, opacity: 0.85 }}>({tab.count})</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Segmented mode / operation selector group.
 * - Vertical card: wrapping flex strip (`flex: 1 0 auto`) so button labels NEVER overflow or clip.
 * - Horizontal bar: compact inline strip.
 * - When `connected` is true: renders as a seamless single-border connected strip with hairline dividers.
 */
export function HudSegmented({
  ariaLabel,
  connected = false,
  children,
}: {
  ariaLabel?: string;
  columns?: number;
  connected?: boolean;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  const category = useHudCategory();
  const accentStyle = connected
    ? ({ '--gcad-hud-accent': hudAccent(category) } as React.CSSProperties)
    : undefined;

  if (connected) {
    return (
      <div
        className="gcad-hud-segmented-connected"
        role={ariaLabel ? 'group' : undefined}
        aria-label={ariaLabel}
        style={{
          ...accentStyle,
          display: layout === 'vertical' ? 'flex' : 'inline-flex',
          width: layout === 'vertical' ? '100%' : 'auto',
          flexShrink: 0,
        }}
      >
        {children}
      </div>
    );
  }
  if (layout === 'vertical') {
    return (
      <div
        role={ariaLabel ? 'group' : undefined}
        aria-label={ariaLabel}
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 4,
          width: '100%',
        }}
      >
        {children}
      </div>
    );
  }
  return (
    <div
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexWrap: 'nowrap', flexShrink: 0 }}
    >
      {children}
    </div>
  );
}

/**
 * Unified vertical section with optional inline header rule (`title`) or hairline divider.
 */
export function HudSection({
  title,
  divided = true,
  horizontalFullRow = false,
  children,
}: {
  title?: string;
  divided?: boolean;
  horizontalFullRow?: boolean;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  const isPhoneHorizontal = useIsPhoneHorizontal();
  if (layout === 'vertical') {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: 5,
          paddingTop: !title && divided ? 6 : 0,
          borderTop: !title && divided ? `1px solid ${cssVar('border')}` : 'none',
        }}
      >
        {title ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 0, marginBottom: 0 }}>
            <span
              style={{
                fontSize: 9.5,
                fontWeight: 600,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
                color: cssVar('text-muted'),
                whiteSpace: 'nowrap',
              }}
            >
              {title}
            </span>
            <span
              aria-hidden="true"
              style={{ flex: 1, height: 1, background: cssVar('border'), minWidth: 12 }}
            />
          </div>
        ) : null}
        {children}
      </div>
    );
  }
  if (!horizontalFullRow) {
    return <div style={{ display: 'contents' }}>{children}</div>;
  }
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        justifyContent: 'flex-start',
        gap: isPhoneHorizontal ? 5 : 7,
        width: '100%',
        paddingTop: divided ? 5 : 0,
        borderTop: divided ? `1px solid ${cssVar('border')}` : 'none',
      }}
    >
      {children}
    </div>
  );
}

export function HudCheckbox({
  checked,
  onChange,
  label,
  title,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  title?: string;
  disabled?: boolean;
}) {
  const category = useHudCategory();
  const accent = hudAccent(category);
  return (
    <label
      title={title}
      style={{
        ...hudCheckboxLabelStyle,
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? 'default' : 'pointer',
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onChange={(e) => onChange(e.target.checked)}
        style={{ margin: 0, cursor: disabled ? 'default' : 'pointer', accentColor: accent }}
      />
      <span>{label}</span>
    </label>
  );
}

export function HudActions({ children }: { children: React.ReactNode }) {
  const { layout, isPhoneHorizontal, horizontalActionsHost, horizontalActionsRightExtendPx } =
    useContext(HudShellContext);
  if (layout === 'vertical') {
    return (
      <div
        className="gcad-hud-actions"
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 2,
          backgroundColor: cssVar('chrome-inset'),
          backgroundImage: `linear-gradient(${cssVar('section-bg')}, ${cssVar('section-bg')})`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 6,
          margin: '2px -9px 0 -9px',
          padding: '8px 9px 10px 9px',
          borderTop: `1px solid ${cssVar('border')}`,
        }}
      >
        {children}
      </div>
    );
  }
  if (isPhoneHorizontal) {
    return (
      <div
        className="gcad-hud-actions"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          flexShrink: 0,
          marginLeft: 'auto',
        }}
      >
        {children}
      </div>
    );
  }
  const inner = (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        flexShrink: 0,
        marginLeft: 'auto',
        ...(horizontalActionsRightExtendPx ? { marginRight: -horizontalActionsRightExtendPx } : {}),
      }}
    >
      {children}
    </div>
  );
  if (horizontalActionsHost) {
    return createPortal(inner, horizontalActionsHost);
  }
  return inner;
}

/**
 * Target/step pill strip wrapper (`hudStepsGroupStyle`).
 * - Vertical card (1 step): stretches cleanly across row without clipping segment text.
 * - Vertical card (2+ steps): automatically stacks each step as its own full-width rounded
 *   pill row (matching PluginHud) so multi-step native HUDs never cram labels side-by-side.
 * - Horizontal bar: compact inline step group.
 */
export function HudSteps({
  ariaLabel,
  children,
}: {
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
  const items = React.Children.toArray(children).filter(Boolean);

  if (layout === 'vertical' && items.length > 1) {
    return (
      <div
        className="gcad-hud-steps gcad-hud-steps-stacked"
        role={ariaLabel ? 'group' : undefined}
        aria-label={ariaLabel}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        {items.map((child, idx) => {
          if (!React.isValidElement<{ style?: React.CSSProperties }>(child)) return child;
          const prevStyle = child.props.style ?? {};
          return React.cloneElement(child, {
            key: child.key ?? idx,
            style: {
              ...prevStyle,
              flex: '0 0 auto',
              width: '100%',
              height: 30,
              borderTop: `1px solid ${cssVar('border')}`,
              borderRight: `1px solid ${cssVar('border')}`,
              borderLeft: `1px solid ${cssVar('border')}`,
              borderBottom: prevStyle.borderBottom ?? `1px solid ${cssVar('border')}`,
              borderRadius: 6,
              overflow: 'hidden',
              boxSizing: 'border-box',
            },
          });
        })}
      </div>
    );
  }

  return (
    <div
      className="gcad-hud-steps"
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      style={
        layout === 'vertical'
          ? {
              ...hudStepsGroupStyle,
              display: 'flex',
              width: '100%',
              height: 30,
              boxSizing: 'border-box',
            }
          : {
              ...hudStepsGroupStyle,
              height: 32,
              alignItems: 'stretch',
              boxSizing: 'border-box',
            }
      }
    >
      {children}
    </div>
  );
}

const STEP_DONE_GREEN = '#22c55e';

/**
 * Mathematically centered SVG numbered step badge shared by all tool HUDs.
 * - `done`: soft green circle with centered green checkmark
 * - `active`: solid accent circle with step number
 * - `!done && !active`: hollow dashed accent circle signaling a required empty step
 */
export function HudStepBadge({
  step,
  active,
  done,
  category,
}: {
  step: number;
  active: boolean;
  done: boolean;
  category?: HudCategory;
}) {
  const ctxCat = useHudCategory();
  const accent = hudAccent(category ?? ctxCat);
  const needsPick = !done && !active;
  const stroke = done
    ? STEP_DONE_GREEN
    : active
      ? accent
      : `color-mix(in srgb, ${accent} 80%, ${cssVar('text-muted')})`;
  const fill = done
    ? `color-mix(in srgb, ${STEP_DONE_GREEN} 18%, transparent)`
    : active
      ? accent
      : 'transparent';
  const textFill = active
    ? cssVar('accent-text')
    : `color-mix(in srgb, ${accent} 88%, ${cssVar('text')})`;

  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <circle
        cx="8"
        cy="8"
        r="6.75"
        fill={fill}
        stroke={stroke}
        strokeWidth={needsPick ? 1.25 : 1.15}
        strokeDasharray={needsPick ? '2.3 1.9' : undefined}
      />
      {done ? (
        <path
          d="M4.8 8.2L7 10.4L11.4 5.7"
          fill="none"
          stroke={STEP_DONE_GREEN}
          strokeWidth={1.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <text
          x="8"
          y="8"
          textAnchor="middle"
          dominantBaseline="central"
          fill={textFill}
          fontSize="9.5"
          fontWeight="700"
          style={{ fontFamily: 'inherit', userSelect: 'none' }}
        >
          {step}
        </text>
      )}
    </svg>
  );
}

export function hudStepSegmentStateStyle(
  category: HudCategory,
  active: boolean,
  done: boolean,
  borderLeft: boolean,
  isVertical: boolean,
): React.CSSProperties {
  const accent = hudAccent(category);
  const needsPick = !done && !active;
  const activeEmpty = active && !done;
  return {
    display: 'inline-flex',
    alignItems: 'center',
    height: '100%',
    padding: '0 8px',
    boxSizing: 'border-box',
    borderLeft: borderLeft ? `1px solid ${cssVar('border')}` : 'none',
    background: activeEmpty
      ? `color-mix(in srgb, ${accent} 16%, transparent)`
      : active && done
        ? `color-mix(in srgb, ${STEP_DONE_GREEN} 10%, transparent)`
        : cssVar('section-bg'),
    boxShadow: activeEmpty
      ? `inset 0 -2px 0 ${accent}`
      : active && done
        ? `inset 0 -2px 0 color-mix(in srgb, ${STEP_DONE_GREEN} 75%, transparent)`
        : undefined,
    borderBottom: needsPick
      ? `1.5px dashed color-mix(in srgb, ${accent} 65%, transparent)`
      : undefined,
    color: activeEmpty ? accent : cssVar('text-muted'),
    fontSize: 11,
    fontWeight: 500,
    letterSpacing: '0.02em',
    whiteSpace: 'nowrap',
    ...(isVertical
      ? { flex: '1 1 0%', minWidth: 0, justifyContent: 'space-between', overflow: 'hidden' }
      : null),
  };
}

export function hudStepHitStateBtnStyle(
  category: HudCategory,
  active: boolean,
  done: boolean,
): React.CSSProperties {
  const accent = hudAccent(category);
  const needsPick = !done && !active;
  return {
    border: 'none',
    background: 'transparent',
    font: 'inherit',
    fontSize: 11,
    fontWeight: active ? 600 : 500,
    padding: 0,
    cursor: 'pointer',
    height: '100%',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    color: active && !done
      ? accent
      : done
        ? cssVar('text')
        : needsPick
          ? `color-mix(in srgb, ${accent} 58%, ${cssVar('text')})`
          : cssVar('text-faint'),
    whiteSpace: 'nowrap',
    minWidth: 0,
    overflow: 'hidden',
  };
}

export const hudStepTextStyle: React.CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/**
 * Unified step content for placement pickers across desktop & mobile:
 * - When empty (`!value`): displays just `label` (e.g. "Plane", "Center").
 * - In vertical desktop (`isVertical`): single-line split row — muted `label` on left,
 *   crisp `value` on right (zero extra height, zero truncation).
 * - In horizontal / bottom-pegged (`!isVertical`): compact 2-line micro-label pill
 *   (tiny uppercase `LABEL` over bold `value`) to keep the bottom bar ultra-low.
 */
export function HudStepLabelValue({
  label,
  value,
  emptyText,
  isVertical,
}: {
  label: string;
  value: string | null;
  emptyText?: string;
  isVertical: boolean;
}) {
  if (!value) {
    return <span style={hudStepTextStyle}>{emptyText ?? label}</span>;
  }
  if (isVertical) {
    return (
      <span
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flex: '1 1 0%',
          minWidth: 0,
        }}
      >
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 500,
            color: cssVar('text-muted'),
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {label}
        </span>
        <span style={{ ...hudStepTextStyle, textAlign: 'right', fontWeight: 600 }}>
          {value}
        </span>
      </span>
    );
  }
  return (
    <span
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        justifyContent: 'center',
        lineHeight: 1.08,
        minWidth: 0,
        gap: 1,
        padding: '2px 0',
      }}
    >
      <span
        style={{
          fontSize: 8.5,
          fontWeight: 600,
          letterSpacing: '0.04em',
          textTransform: 'uppercase',
          color: cssVar('text-muted'),
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          maxWidth: '100%',
        }}
      >
        {label}
      </span>
      <span style={{ ...hudStepTextStyle, fontSize: 11, fontWeight: 600, maxWidth: '100%' }}>
        {value}
      </span>
    </span>
  );
}

/**
 * Status/selection prompt badge that wraps cleanly if needed without scrolling horizontally.
 */
export function HudStatusPill({
  category,
  active = false,
  filled = false,
  children,
}: {
  category?: HudCategory;
  active?: boolean;
  filled?: boolean;
  children: React.ReactNode;
}) {
  const ctxCat = useHudCategory();
  const layout = useHudLayout();
  const base = hudStatusPillStyle(category ?? ctxCat, active, filled);
  if (layout === 'vertical') {
    return (
      <span
        style={{
          ...base,
          width: '100%',
          height: 'auto',
          minHeight: 30,
          padding: '5px 8px',
          whiteSpace: 'normal',
          justifyContent: 'space-between',
          lineHeight: 1.35,
          boxSizing: 'border-box',
        }}
      >
        {children}
      </span>
    );
  }
  return <span style={base}>{children}</span>;
}

export function adaptiveFieldBoxStyle(
  category: HudCategory,
  hot: boolean,
  layout: HudLayoutMode,
): React.CSSProperties {
  const base = hudFieldBoxStyle(category, hot);
  if (layout === 'vertical') {
    return { ...base, height: 30, flex: '0 0 auto' };
  }
  return base;
}

export function adaptiveInputStyle(
  layout: HudLayoutMode,
  horizontalWidth = 52,
  value?: string,
): React.CSSProperties {
  const len = value ? value.length : 0;
  const verticalWidth =
    len > 10 ? Math.min(132, VERTICAL_DEFAULT_INPUT_PX + (len - 10) * 7) : VERTICAL_DEFAULT_INPUT_PX;
  if (layout === 'vertical') {
    return {
      ...hudInputStyle,
      width: verticalWidth,
      minWidth: VERTICAL_DEFAULT_INPUT_PX,
      fontSize: 12,
      fontFamily: 'inherit',
      padding: '0 4px 0 6px',
    };
  }
  const isPhone = typeof window !== 'undefined' && window.innerWidth < 540;
  const baseMinWidth = isPhone ? Math.min(horizontalWidth, PHONE_DEFAULT_INPUT_MIN_PX) : horizontalWidth;
  const autoHorizontalWidth = isPhone
    ? len > 0
      ? Math.max(baseMinWidth, Math.min(120, len * 7 + 12))
      : baseMinWidth
    : len > 0
      ? Math.max(baseMinWidth, Math.min(132, len * 8 + 16))
      : baseMinWidth;
  return {
    ...hudInputStyle,
    width: autoHorizontalWidth,
    minWidth: baseMinWidth,
    flexShrink: 0,
    fontSize: 12,
    fontFamily: 'inherit',
    padding: isPhone ? '0 3px 0 4px' : '0 4px 0 6px',
  };
}

export function adaptiveModeBtnStyle(
  category: HudCategory,
  on: boolean,
  layout: HudLayoutMode,
  extra?: React.CSSProperties,
): React.CSSProperties {
  const base = hudModeBtnStyle(category, on);
  return {
    ...base,
    height: 26,
    padding: '0 8px',
    ...extra,
    ...(layout === 'vertical'
      ? { height: 30, minHeight: 30, padding: '0 9px', flex: '1 0 auto', whiteSpace: 'nowrap', justifyContent: 'center' }
      : null),
  };
}

/**
 * Shared integer quantity stepper with custom − / + buttons (never native number spinners)
 * sized to match other HUD controls (`30px` vertical / `26px` horizontal).
 */
export function HudQtyStepper({
  value,
  min = 1,
  max = 100,
  ariaLabel,
  title,
  onChange,
}: {
  value: string;
  min?: number;
  max?: number;
  ariaLabel: string;
  title?: string;
  onChange: (next: string) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const isVertical = layout === 'vertical';
  const num = Number(value);
  const current = Number.isFinite(num) ? Math.round(num) : min;
  const step = (delta: number) => {
    const next = Math.max(min, Math.min(max, current + delta));
    onChange(String(next));
  };
  const btnStyle: React.CSSProperties = {
    width: isVertical ? 28 : isPhoneHorizontal ? 22 : 24,
    height: '100%',
    border: 'none',
    background: 'transparent',
    color: cssVar('text-muted'),
    cursor: 'pointer',
    fontSize: 14,
    lineHeight: 1,
    padding: 0,
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
  };
  return (
    <div
      title={title ?? ariaLabel}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        borderRadius: 6,
        border: `1px solid ${cssVar('border')}`,
        background: cssVar('input-bg'),
        overflow: 'hidden',
        boxSizing: 'border-box',
        height: isVertical ? 30 : 26,
        width: isVertical ? 96 : isPhoneHorizontal ? 74 : 86,
        flexShrink: 0,
      }}
    >
      <button
        type="button"
        aria-label={t('chrA.hud.decrease', { label: ariaLabel })}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(-1)}
        style={btnStyle}
      >
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          flex: 1,
          minWidth: isPhoneHorizontal ? 26 : 32,
          width: isPhoneHorizontal ? 28 : 34,
          textAlign: 'center',
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: cssVar('text'),
          fontSize: 12,
          fontVariantNumeric: 'tabular-nums',
          padding: '0 2px',
        }}
      />
      <button
        type="button"
        aria-label={t('chrA.hud.increase', { label: ariaLabel })}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(1)}
        style={btnStyle}
      >
        +
      </button>
    </div>
  );
}
