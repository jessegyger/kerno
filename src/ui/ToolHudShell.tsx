import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { GripHorizontal } from 'lucide-react';
import { sketchTools } from '../sketch/registry';
import { cssVar } from './theme';
import { HudCloseButton } from './HudCloseButton';
import {
  hudAccent,
  hudCheckboxLabelStyle,
  hudErrorStyle,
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
  clampDockCoordinates,
  computeDockPlacement,
  defaultToolDockSpec,
  defaultToolDockSpecForTool,
  getDockBucket,
  inferHudLayoutFromCenter,
  specFromRect,
  useToolDockStore,
  useViewportRect,
} from './toolDockStore';

interface HudShellContextValue {
  layout: HudLayoutMode;
  category: HudCategory;
}

const HudShellContext = createContext<HudShellContextValue>({
  layout: 'vertical',
  category: 'solid',
});

export function useHudLayout(): HudLayoutMode {
  return useContext(HudShellContext).layout;
}

export function useHudCategory(): HudCategory {
  return useContext(HudShellContext).category;
}

const VERTICAL_ESTIMATED_WIDTH = 200;
const ESTIMATED_HORIZONTAL_WIDTH = 520;
const VERTICAL_DEFAULT_INPUT_PX = 72; // Fits ~10 characters such as 23456.1234

export interface ToolHudShellProps {
  category: HudCategory;
  title: string;
  toolId?: string;
  icon?: React.ReactNode;
  as?: 'form' | 'div';
  onSubmit?: (e: React.FormEvent) => void;
  onClose?: () => void;
  closeLabel?: string;
  closeTitle?: string;
  error?: string | null;
  errorActions?: React.ReactNode;
  dataTestId?: string;
  verticalWidth?: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
  zIndex?: number;
  /** When true (e.g. PerfLogWindow), keeps its own position separate from shared tool boxes. */
  independentPosition?: boolean;
  /** When true (e.g. AppearanceHud), always renders with top header + vertical body rather than horizontal strip. */
  forceVertical?: boolean;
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
`;

export function ToolHudShell({
  category,
  title,
  toolId,
  icon,
  as = 'form',
  onSubmit,
  onClose,
  closeLabel = 'Close tool',
  closeTitle = 'Close (Esc)',
  error,
  errorActions,
  dataTestId,
  verticalWidth,
  defaultHeight,
  minWidth,
  minHeight,
  zIndex = 70,
  independentPosition = false,
  forceVertical = false,
  children,
}: ToolHudShellProps) {
  const layoutKey = toolId ?? title.toLowerCase();
  const { width: vw, height: vh, deviceKind } = useViewportRect();
  const bucket = getDockBucket(vw, vh, deviceKind);
  const savedToolSpec = useToolDockStore((s) => s.toolDocks[layoutKey]?.[bucket]);
  const savedGlobalSpec = useToolDockStore((s) => s.docks[bucket]);
  const savedSize = useToolDockStore((s) => s.toolSizes[layoutKey]);
  const setDockForBucket = useToolDockStore((s) => s.setDockForBucket);
  const resetDockForBucket = useToolDockStore((s) => s.resetDockForBucket);
  const setToolDock = useToolDockStore((s) => s.setToolDock);
  const setToolSize = useToolDockStore((s) => s.setToolSize);
  const resetToolLayout = useToolDockStore((s) => s.resetToolLayout);

  const activeSpec = independentPosition
    ? (savedToolSpec ??
      defaultToolDockSpecForTool(layoutKey, vw, vh, deviceKind) ??
      defaultToolDockSpec(vw, vh, deviceKind))
    : (savedGlobalSpec ?? defaultToolDockSpecForTool(layoutKey, vw, vh, deviceKind) ?? defaultToolDockSpec(vw, vh, deviceKind));

  const panelRef = useRef<HTMLElement | null>(null);
  const [measuredSize, setMeasuredSize] = useState<DockSize>({
    width: savedSize?.width ?? verticalWidth ?? VERTICAL_ESTIMATED_WIDTH,
    height: savedSize?.height ?? defaultHeight ?? 160,
  });
  const [needsYScroll, setNeedsYScroll] = useState(false);
  const [drag, setDrag] = useState<ActiveDragState | null>(null);
  const [resize, setResize] = useState<ActiveResizeState | null>(null);

  useLayoutEffect(() => {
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
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [vw, vh, bucket, drag?.layout]);

  const placed = computeDockPlacement(activeSpec, measuredSize, vw, vh);
  const effectiveLayout: HudLayoutMode = forceVertical
    ? 'vertical'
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

      const tentativeLeft = e.clientX - drag.grabOffsetX;
      const tentativeTop = e.clientY - drag.grabOffsetY;
      const nextLayout = forceVertical
        ? 'vertical'
        : inferHudLayoutFromCenter(
            tentativeLeft + curW / 2,
            tentativeTop + curH / 2,
            vw,
            vh,
          );

      let nextGrabOffsetX = drag.grabOffsetX;
      let nextW = curW;
      if (nextLayout !== drag.layout && !savedSize) {
        nextW =
          nextLayout === 'vertical'
            ? Math.min(verticalWidth ?? VERTICAL_ESTIMATED_WIDTH, vw - 16)
            : Math.min(ESTIMATED_HORIZONTAL_WIDTH, vw - 16);
        nextGrabOffsetX = Math.round(nextW * drag.grabFracX);
      }

      const nextLeftRaw = e.clientX - nextGrabOffsetX;
      const nextTopRaw = e.clientY - drag.grabOffsetY;
      const clamped = clampDockCoordinates(nextLeftRaw, nextTopRaw, nextW, curH, vw, vh);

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
        if (independentPosition) {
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
  }, [drag, measuredSize.height, measuredSize.width, vw, vh, bucket, layoutKey, savedSize, verticalWidth, independentPosition, setToolDock, setDockForBucket]);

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
        setToolSize(layoutKey, size);
        if (independentPosition) {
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
  }, [resize, vw, vh, bucket, layoutKey, minWidth, minHeight, independentPosition, setToolDock, setDockForBucket, setToolSize]);

  const handleResizeStart = (edge: ResizeEdge, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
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

  const accent = hudAccent(category);
  const isVertical = effectiveLayout === 'vertical';
  const resolvedIcon =
    icon ?? (toolId ? sketchTools().find((t) => t.id === toolId)?.icon ?? null : null);

  // Edge-pinned CSS coordinates ensure any tool expansion grows inward toward the viewport center
  // rather than overflowing past a screen edge.
  const positionStyle: React.CSSProperties = drag
    ? { left: drag.left, top: drag.top }
    : resize
      ? { left: resize.left, top: resize.top }
      : {
          ...(placed.pinX === 'right'
            ? { right: placed.right, left: 'auto' }
            : placed.pinX === 'center'
              ? {
                  left: '50%',
                  transform: activeSpec.offsetX
                    ? `translateX(calc(-50% + ${activeSpec.offsetX}px))`
                    : 'translateX(-50%)',
                }
              : { left: placed.left }),
          ...(placed.pinY === 'bottom'
            ? { bottom: placed.bottom, top: 'auto' }
            : { top: placed.top }),
        };

  const explicitWidth = resize?.width ?? savedSize?.width ?? (isVertical ? verticalWidth : undefined);
  const explicitHeight = resize?.height ?? savedSize?.height ?? (isVertical ? defaultHeight : undefined);

  const isPhoneHorizontal = !isVertical && vw < 540;
  const hasTopHeaderBar = isVertical || isPhoneHorizontal;
  const containerStyle: React.CSSProperties = {
    position: 'fixed',
    ...positionStyle,
    zIndex,
    display: 'flex',
    flexDirection: hasTopHeaderBar ? 'column' : 'row',
    flexWrap: 'nowrap',
    alignItems: hasTopHeaderBar ? 'stretch' : 'center',
    justifyContent: hasTopHeaderBar ? 'flex-start' : 'space-between',
    gap: isVertical ? 8 : isPhoneHorizontal ? 5 : 8,
    width: explicitWidth ? Math.min(explicitWidth, vw - 16) : 'max-content',
    height: explicitHeight ? Math.min(explicitHeight, vh - 56) : undefined,
    minWidth: minWidth ?? (isVertical ? 176 : undefined),
    minHeight: minHeight,
    maxWidth: explicitWidth
      ? 'calc(100vw - 16px)'
      : isVertical
        ? 'min(296px, calc(100vw - 16px))'
        : 'calc(100vw - 16px)',
    maxHeight: 'calc(100vh - 56px)',
    overflowX: 'hidden',
    overflowY: isVertical && !explicitHeight && needsYScroll ? 'auto' : 'hidden',
    padding: isVertical ? '0 0 10px 0' : isPhoneHorizontal ? '0 0 6px 0' : '6px 8px 6px 10px',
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
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: isPhoneHorizontal ? '4px 6px 4px 8px' : '8px 8px 7px 10px',
        borderBottom: `1px solid ${cssVar('border')}`,
        cursor: drag ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none',
        flexShrink: 0,
      }
    : {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        paddingRight: 4,
        cursor: drag ? 'grabbing' : 'grab',
        userSelect: 'none',
        touchAction: 'none',
        flexShrink: 0,
      };

  const bodyStyle: React.CSSProperties = isVertical
    ? {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 9,
        padding: '2px 9px 0 9px',
        ...(explicitHeight ? { flex: 1, minHeight: 0, overflowY: 'auto' } : {}),
      }
    : {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'flex-start',
        gap: isPhoneHorizontal ? '5px 6px' : 6,
        padding: isPhoneHorizontal ? '0 7px' : 0,
        minWidth: 0,
        flex: '1 1 auto',
      };

  const content = (
    <HudShellContext.Provider value={{ layout: effectiveLayout, category }}>
      <style>{HUD_SCROLL_CSS}</style>
      <div
        onPointerDown={handleDragStart}
        onDoubleClick={() => {
          resetToolLayout(layoutKey, bucket);
          if (!independentPosition) resetDockForBucket(bucket);
        }}
        title="Drag to move · Drag corners/edges to resize · Double-click to reset"
        style={headerStyle}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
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
            style={{
              fontSize: 10.5,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
              color: accent,
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </strong>
        </span>
        {hasTopHeaderBar && onClose ? (
          <HudCloseButton onClick={onClose} title={closeTitle} ariaLabel={closeLabel} />
        ) : null}
      </div>

      <div style={bodyStyle}>
        {children}

        {error ? (
          <div
            role="alert"
            style={{
              ...hudErrorStyle,
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: isVertical ? 'space-between' : 'center',
              gap: 6,
              textAlign: isVertical ? 'left' : 'center',
              padding: isVertical ? '2px 0' : '0 4px',
            }}
          >
            <span style={{ minWidth: 0, flex: isVertical ? 1 : undefined }}>{error}</span>
            {errorActions}
          </div>
        ) : null}
      </div>

      {!hasTopHeaderBar && onClose ? (
        <HudCloseButton onClick={onClose} title={closeTitle} ariaLabel={closeLabel} />
      ) : null}

      {RESIZE_HANDLES.map(({ edge, style }) => (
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
      ))}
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
    </HudShellContext.Provider>
  );

  const setRef = (node: HTMLElement | null) => {
    panelRef.current = node;
  };

  const shellClass = isVertical ? 'gcad-tool-hud-scroll gcad-tool-hud-vertical' : 'gcad-tool-hud-scroll';

  if (as === 'div') {
    return (
      <div ref={setRef} className={shellClass} data-testid={dataTestId} style={containerStyle}>
        {content}
      </div>
    );
  }

  return (
    <form
      ref={setRef}
      className={shellClass}
      data-testid={dataTestId}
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

/**
 * Segmented mode / operation selector group.
 * - Vertical card: wrapping flex strip (`flex: 1 0 auto`) so button labels NEVER overflow or clip.
 * - Horizontal bar: compact inline strip.
 */
export function HudSegmented({
  ariaLabel,
  children,
}: {
  ariaLabel?: string;
  columns?: number;
  children: React.ReactNode;
}) {
  const layout = useHudLayout();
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
  if (layout === 'vertical') {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: 7,
          paddingTop: !title && divided ? 8 : 3,
          borderTop: !title && divided ? `1px solid ${cssVar('border')}` : 'none',
        }}
      >
        {title ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, marginBottom: 1 }}>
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
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        justifyContent: 'center',
        gap: 7,
        width: horizontalFullRow ? '100%' : 'auto',
        paddingTop: horizontalFullRow && divided ? 5 : 0,
        borderTop: horizontalFullRow && divided ? `1px solid ${cssVar('border')}` : 'none',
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
  const layout = useHudLayout();
  if (layout === 'vertical') {
    return (
      <div
        className="gcad-hud-actions"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 6,
          paddingTop: 8,
          marginTop: 2,
          borderTop: `1px solid ${cssVar('border')}`,
        }}
      >
        {children}
      </div>
    );
  }
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0, marginLeft: 'auto' }}>
      {children}
    </div>
  );
}

/**
 * Target/step pill strip wrapper (`hudStepsGroupStyle`).
 * - Vertical card: stretches cleanly across row without clipping segment text.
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
              minHeight: 30,
            }
          : hudStepsGroupStyle
      }
    >
      {children}
    </div>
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
  return {
    ...hudInputStyle,
    width: horizontalWidth,
    fontSize: 12,
    fontFamily: 'inherit',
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
