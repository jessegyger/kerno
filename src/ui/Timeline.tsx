/**
 * Compact timeline along the bottom.
 * Features are square icons. The playhead drags to roll the model back.
 * A long row scrolls inside the bar. A thin thumb sits along the top of the icons only when that row overflows.
 * A right click edits or deletes the feature under the pointer.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { Box, ChevronLeft, ChevronRight, MoreVertical, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useSketchStore } from '../sketch/store';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from './windowFocus';
import {
  constraintsOf,
  curvesOf,
  featureIdOf,
  pickedFaceOf,
  regionKeysOf,
  type SelectionItem,
  useSelectionStore,
} from '../session/selection';
import type { FeatureNode } from '../core/document/types';
import { validateFeatureReorder } from '../core/document/edit';
import { sketchTools, toolFamily, toolForFeature, type OwnedSolid } from '../sketch/registry';
import '../solid/extrudeTool';
import '../solid/revolveTool';
import '../solid/filletTool';
import '../solid/chamferTool';
import '../solid/scaleTool';
import '../solid/draftTool';
import '../solid/holeTool';
import '../solid/combineTool';
import '../solid/mirrorTool';
import '../solid/patternRectTool';
import '../solid/patternCircTool';
import '../solid/moveTool';
import '../solid/headlessFeatureTools';
import '../sketch/textTool';
import '../construction/constructionPlaneTools';
import { ConstructionMark, SketchMark } from './marks';
import { isEligibleMirrorFeature, useMirrorStore } from '../solid/mirrorSession';
import { usePluginToolStore } from '../plugins/session';
import { FeatureMenu, featureForFace } from './featureMenu';
import { cssVar } from './theme';
import { TIMELINE_BOTTOM, TIMELINE_HEIGHT_PX } from './chromeLayout';
import { RebuildButton } from './RebuildButton';
import { useDeviceKind } from './deviceLayout';
import { tDefaultName, useT } from '../i18n';

/** Painted thumb. Thinner than the rejected 12px rail, thicker than the native 4px edge bar. */
export const TIMELINE_THUMB_PX = 6;
const THUMB_MIN_PX = 48;

/**
 * Quiet thumb. Mixed from the timeline text and background, not the playhead amber.
 * Kept as one string so the bar and its tests cannot drift apart.
 */
export const TIMELINE_THUMB_PAINT =
  'color-mix(in srgb, var(--gcad-text) 75%, var(--gcad-timeline-bg))';

/** No top lane unless the row overflows. The lane is the thumb, not an empty strip. */
export function timelineBarPadding(overflowing: boolean): string {
  return overflowing ? `${TIMELINE_THUMB_PX}px 8px 0` : '0 8px';
}

/** Thumb geometry for the timeline. Null when the row fits. */
export function timelineThumb(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  trackWidth: number,
): { left: number; width: number } | null {
  if (scrollWidth <= clientWidth + 1 || trackWidth <= 0 || clientWidth <= 0) return null;
  const width = Math.min(trackWidth, Math.max(THUMB_MIN_PX, (clientWidth / scrollWidth) * trackWidth));
  const maxScroll = scrollWidth - clientWidth;
  const travel = Math.max(1, trackWidth - width);
  const left = Math.min(travel, Math.max(0, (scrollLeft / maxScroll) * travel));
  return { left, width };
}

const SLOT = 28;

export function featureIdForSelection(
  items: SelectionItem[],
  features: FeatureNode[],
  solids: OwnedSolid[],
): string | null {
  const explicit = featureIdOf(items);
  if (explicit) return explicit;

  const hasFeature = (id: string) => features.some((f) => f.id === id);

  // Highlight the owning timeline step as a visual reference when a face is picked,
  // without adding a feature selection to the viewport.
  const face = pickedFaceOf(items);
  if (face) {
    const owned = featureForFace(face.faceName, features, solids);
    if (owned) return owned.id;
    const prefix = face.faceName.split('/')[0];
    if (prefix && hasFeature(prefix)) return prefix;
  }

  const curves = curvesOf(items);
  for (const curve of curves) {
    if (curve.kind === 'line') {
      if (hasFeature(curve.sketchId)) return curve.sketchId;
    } else {
      for (let i = features.length - 1; i >= 0; i -= 1) {
        const feature = features[i];
        if (!feature.suppressed && curve.edgeName.includes(`${feature.id}/`)) {
          const tool = toolForFeature(feature.type);
          if (tool?.highlight?.(feature, solids).edges.includes(curve.edgeName)) {
            return feature.id;
          }
        }
      }
      for (let i = features.length - 1; i >= 0; i -= 1) {
        const feature = features[i];
        const tool = toolForFeature(feature.type);
        if (tool?.highlight?.(feature, solids).edges.includes(curve.edgeName)) {
          return feature.id;
        }
      }
      const prefix = curve.edgeName.split('/')[0];
      if (prefix && hasFeature(prefix)) return prefix;
    }
  }

  const regions = regionKeysOf(items);
  for (const key of regions) {
    const sketchId = key.startsWith('text:') ? key.split(':')[1] : key.split(':')[0];
    if (sketchId && hasFeature(sketchId)) return sketchId;
  }

  const cons = constraintsOf(items);
  for (const c of cons) {
    if (hasFeature(c.sketchId)) return c.sketchId;
  }

  return null;
}

export const Timeline: React.FC = () => {
  const t = useT();
  const surfaceId = 'chrome:timeline';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const raiseTimeline = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId]);
  const { document, movePlayhead } = useDocumentStore();
  const reports = useKernelStore((s) => s.features);
  const solids = useKernelStore((s) => s.solids);
  const waiting = useKernelStore((s) => s.hydratedFromCache);
  const kernelStatus = useKernelStore((s) => s.status);
  const hover = useSelectionStore((s) => s.hoverFeature);
  const select = useSelectionStore((s) => s.selectFeature);
  const selectionItems = useSelectionStore((s) => s.items);
  const selectedId = featureIdForSelection(selectionItems, document.features, solids);
  const mirrorPickingFeatures = useMirrorStore(
    (s) => s.active && s.type === 'features' && s.pick === 'objects',
  );
  const mirrorFeatureIds = useMirrorStore((s) => s.featureIds);
  const mirrorEditingId = useMirrorStore((s) => s.editingId);
  const pluginPickingFeatures = usePluginToolStore(
    (s) => s.active && s.pickMode?.kind === 'features',
  );
  const pluginPickInputId = usePluginToolStore((s) =>
    s.active && s.pickMode?.kind === 'features' ? s.pickMode.inputId : null,
  );
  const rowRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbDrag = useRef<{ x: number; scroll: number } | null>(null);
  const dragging = useRef(false);
  const reorderPending = useRef<{
    id: string;
    name: string;
    fromIndex: number;
    startX: number;
    startY: number;
    pointerType: string;
    pointerId: number;
    target: HTMLButtonElement;
    active: boolean;
    longPressTimer: number | null;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const [reorderDrag, setReorderDrag] = useState<{
    id: string;
    fromIndex: number;
    dropSlot: number;
    targetIndex: number;
    valid: boolean;
    reason?: string;
  } | null>(null);
  const [metrics, setMetrics] = useState({ scrollLeft: 0, scrollWidth: 0, clientWidth: 0 });
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const device = useDeviceKind();
  const [playbackOpen, setPlaybackOpen] = useState(() => device === 'desktop');

  const count = document.features.length;
  const playIndex = document.rollbackIndex ?? count;
  const seenCount = useRef(count);
  const didInitialReveal = useRef(false);

  const rollTo = (index: number) => {
    if (waiting) return;
    const clamped = Math.max(0, Math.min(count, index));
    movePlayhead(clamped >= count ? null : clamped);
  };

  useEffect(() => {
    if (!playing) return;
    if (waiting || count === 0 || playIndex >= count) {
      setPlaying(false);
      return;
    }
    if (kernelStatus === 'regenerating' || kernelStatus === 'loading_worker' || kernelStatus === 'loading_model') return;
    const timer = window.setTimeout(() => {
      rollTo(playIndex + 1);
    }, 550);
    return () => window.clearTimeout(timer);
  }, [playing, waiting, count, playIndex, kernelStatus]);

  const jumpStart = () => {
    if (waiting || count === 0) return;
    setPlaying(false);
    rollTo(0);
  };

  const stepBack = () => {
    if (waiting || count === 0 || playIndex <= 0) return;
    setPlaying(false);
    rollTo(playIndex - 1);
  };

  const togglePlay = () => {
    if (waiting || count === 0) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (playIndex >= count) rollTo(0);
    setPlaying(true);
  };

  const stepForward = () => {
    if (waiting || count === 0 || playIndex >= count) return;
    setPlaying(false);
    rollTo(playIndex + 1);
  };

  const jumpEnd = () => {
    if (waiting || count === 0) return;
    setPlaying(false);
    rollTo(count);
  };

  const indexAt = (clientX: number) => {
    const row = rowRef.current;
    if (!row) return playIndex;
    const x = clientX - row.getBoundingClientRect().left;
    return Math.max(0, Math.min(count, Math.round(x / SLOT)));
  };

  const onPlayDown = (event: React.PointerEvent<HTMLDivElement>) => {
    setPlaying(false);
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    rollTo(indexAt(event.clientX));
  };

  const onPlayMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const scroller = scrollRef.current;
    if (scroller && scroller.scrollWidth > scroller.clientWidth) {
      const rect = scroller.getBoundingClientRect();
      const edge = 36;
      if (event.clientX > rect.right - edge) scroller.scrollLeft += 20;
      else if (event.clientX < rect.left + edge) scroller.scrollLeft -= 20;
    }
    rollTo(indexAt(event.clientX));
  };

  const onPlayUp = (event: React.PointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const computeReorderAt = (id: string, fromIndex: number, clientX: number) => {
    const dropSlot = indexAt(clientX);
    const targetIndex =
      dropSlot === fromIndex || dropSlot === fromIndex + 1
        ? fromIndex
        : dropSlot < fromIndex
          ? dropSlot
          : dropSlot - 1;
    const check = validateFeatureReorder(document, id, targetIndex);
    return {
      id,
      fromIndex,
      dropSlot,
      targetIndex,
      valid: check.ok,
      reason: check.ok ? undefined : check.reason,
    };
  };

  const clearPendingReorder = () => {
    const pending = reorderPending.current;
    if (pending?.longPressTimer !== null && pending?.longPressTimer !== undefined) {
      window.clearTimeout(pending.longPressTimer);
    }
    reorderPending.current = null;
  };

  useEffect(() => () => clearPendingReorder(), []);

  const onFeaturePointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    feature: FeatureNode,
    index: number,
  ) => {
    if (waiting || event.button !== 0 || count < 2) return;
    clearPendingReorder();
    const target = event.currentTarget;
    const isTouch = event.pointerType === 'touch';
    const pending = {
      id: feature.id,
      name: feature.name,
      fromIndex: index,
      startX: event.clientX,
      startY: event.clientY,
      pointerType: event.pointerType,
      pointerId: event.pointerId,
      target,
      active: false,
      longPressTimer: null as number | null,
    };
    if (isTouch) {
      // On touchscreens, horizontal finger swipes must scroll the timeline rather than
      // accidentally dragging and reordering features. Require a stationary long-press first.
      pending.longPressTimer = window.setTimeout(() => {
        if (reorderPending.current !== pending || pending.active) return;
        pending.longPressTimer = null;
        pending.active = true;
        suppressClickRef.current = true;
        try {
          pending.target.setPointerCapture(pending.pointerId);
        } catch {
          // Ignore if pointer already lifted
        }
        setReorderDrag(computeReorderAt(pending.id, pending.fromIndex, pending.startX));
      }, 380);
    }
    reorderPending.current = pending;
  };

  const onFeaturePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const pending = reorderPending.current;
    if (!pending) return;
    if (!pending.active) {
      if (pending.pointerType === 'touch') {
        // Any finger movement before the long-press completes is a scroll gesture — cancel reorder.
        if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > 8) {
          clearPendingReorder();
        }
        return;
      }
      const threshold = pending.pointerType === 'pen' ? 10 : 5;
      if (Math.abs(event.clientX - pending.startX) < threshold) return;
      pending.active = true;
      suppressClickRef.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const scroller = scrollRef.current;
    if (scroller && scroller.scrollWidth > scroller.clientWidth) {
      const rect = scroller.getBoundingClientRect();
      const edge = 36;
      if (event.clientX > rect.right - edge) scroller.scrollLeft += 18;
      else if (event.clientX < rect.left + edge) scroller.scrollLeft -= 18;
    }
    setReorderDrag(computeReorderAt(pending.id, pending.fromIndex, event.clientX));
  };

  const onFeaturePointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const pending = reorderPending.current;
    clearPendingReorder();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!pending || !pending.active) {
      setReorderDrag(null);
      return;
    }
    const next = computeReorderAt(pending.id, pending.fromIndex, event.clientX);
    setReorderDrag(null);
    if (next.valid && next.targetIndex !== next.fromIndex) {
      try {
        useDocumentStore.getState().dispatch({
          type: 'feature.reorder',
          version: 1,
          params: { id: pending.id, toIndex: next.targetIndex },
          meta: { source: 'ui', label: `Reorder ${pending.name}` },
        });
      } catch {
        // Dependency check already guarded this
      }
    }
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const onFeaturePointerCancel = (event: React.PointerEvent<HTMLButtonElement>) => {
    clearPendingReorder();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setReorderDrag(null);
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const menuFeature = menu ? document.features.find((feature) => feature.id === menu.id) : undefined;

  const onTimelineMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (waiting) return;
    const host = (event.target as HTMLElement).closest('[data-feature-id]');
    const id = host?.getAttribute('data-feature-id');
    if (!id) {
      setMenu(null);
      return;
    }
    select(id);
    setMenu({ id, x: event.clientX, y: event.clientY });
  };

  const editSketch = (id: string) => {
    if (waiting) return;
    select(id);
    useSketchStore.getState().openSketch(id, true);
    setMenu(null);
  };

  const showPlayhead = (scroller: HTMLDivElement) => {
    const playX = playIndex * SLOT;
    const margin = 16;
    if (playX < scroller.scrollLeft + margin) scroller.scrollLeft = Math.max(0, playX - margin);
    else if (playX > scroller.scrollLeft + scroller.clientWidth - margin) {
      scroller.scrollLeft = Math.max(0, playX - scroller.clientWidth + margin);
    }
  };

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || scroller.clientWidth === 0) return;
    showPlayhead(scroller);
  }, [playIndex]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || scroller.clientWidth === 0) return;
    const grew = count > seenCount.current;
    seenCount.current = count;
    if (!didInitialReveal.current || grew) {
      didInitialReveal.current = true;
      showPlayhead(scroller);
      return;
    }
    if (!selectedId) return;
    const btn = scroller.querySelector<HTMLElement>(`[data-feature-id="${CSS.escape(selectedId)}"]`);
    if (!btn) return;
    const view = scroller.getBoundingClientRect();
    const rect = btn.getBoundingClientRect();
    if (rect.width === 0) return;
    if (rect.left < view.left) scroller.scrollLeft -= view.left - rect.left;
    else if (rect.right > view.right) scroller.scrollLeft += rect.right - view.right;
  }, [count, selectedId]);

  useEffect(() => {
    const onResize = () => {
      const scroller = scrollRef.current;
      if (!scroller || scroller.clientWidth === 0) return;
      const doc = useDocumentStore.getState().document;
      const playX = (doc.rollbackIndex ?? doc.features.length) * SLOT;
      const margin = 16;
      if (playX < scroller.scrollLeft + margin) scroller.scrollLeft = Math.max(0, playX - margin);
      else if (playX > scroller.scrollLeft + scroller.clientWidth - margin) {
        scroller.scrollLeft = Math.max(0, playX - scroller.clientWidth + margin);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const row = rowRef.current;
    if (!el) return;
    const read = () => {
      const next = { scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
      setMetrics((prev) =>
        prev.scrollLeft === next.scrollLeft && prev.scrollWidth === next.scrollWidth && prev.clientWidth === next.clientWidth
          ? prev
          : next,
      );
    };
    read();
    el.addEventListener('scroll', read, { passive: true });
    const observer = new ResizeObserver(read);
    observer.observe(el);
    if (row) observer.observe(row);
    return () => {
      el.removeEventListener('scroll', read);
      observer.disconnect();
    };
  }, [count]);

  const thumb = timelineThumb(metrics.scrollLeft, metrics.scrollWidth, metrics.clientWidth, metrics.clientWidth);

  const scrollFromTrackX = (clientX: number) => {
    const scroller = scrollRef.current;
    const track = trackRef.current;
    if (!scroller || !track || !thumb) return;
    const rect = track.getBoundingClientRect();
    const maxScroll = scroller.scrollWidth - scroller.clientWidth;
    const travel = Math.max(1, rect.width - thumb.width);
    const x = Math.min(travel, Math.max(0, clientX - rect.left - thumb.width / 2));
    scroller.scrollLeft = (x / travel) * maxScroll;
  };

  const onThumbDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    thumbDrag.current = { x: event.clientX, scroll: scroller.scrollLeft };
  };

  const onThumbMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = thumbDrag.current;
    const scroller = scrollRef.current;
    const track = trackRef.current;
    if (!drag || !scroller || !track || !thumb) return;
    const rect = track.getBoundingClientRect();
    const maxScroll = scroller.scrollWidth - scroller.clientWidth;
    const travel = Math.max(1, rect.width - thumb.width);
    scroller.scrollLeft = drag.scroll + ((event.clientX - drag.x) / travel) * maxScroll;
  };

  const onThumbUp = (event: React.PointerEvent<HTMLDivElement>) => {
    thumbDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      if (scroller.scrollWidth <= scroller.clientWidth + 1) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      scroller.scrollLeft += event.deltaY;
      event.preventDefault();
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div
      role="toolbar"
      aria-label={t('timeline.title')}
      aria-disabled={waiting || undefined}
      title={waiting ? t('chrA.waitingForModel') : undefined}
      onPointerDownCapture={raiseTimeline}
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: TIMELINE_BOTTOM,
        height: TIMELINE_HEIGHT_PX,
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        boxSizing: 'border-box',
        padding: timelineBarPadding(thumb != null),
        background: cssVar('timeline-bg'),
        borderTop: `1px solid ${cssVar('border-strong')}`,
        zIndex: surfaceZ,
        userSelect: 'none',
        pointerEvents: waiting ? 'none' : 'auto',
        opacity: waiting ? 0.55 : 1,
        overflow: 'hidden',
        minWidth: 0,
      }}
      onContextMenu={onTimelineMenu}
    >
      <style>{`
        .gcad-timeline-icon svg { width: 15px; height: 15px; display: block; }
        .gcad-timeline-thumb {
          background: ${TIMELINE_THUMB_PAINT};
          box-shadow: 0 0 0 1px color-mix(in srgb, var(--gcad-text) 30%, transparent);
          cursor: grab;
          touch-action: none;
        }
        .gcad-timeline-thumb:hover,
        .gcad-timeline-thumb:active {
          background: color-mix(in srgb, var(--gcad-text) 92%, var(--gcad-timeline-bg));
        }
        .gcad-timeline-thumb:active { cursor: grabbing; }
      `}</style>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 1, flex: 'none' }}>
        <button
          type="button"
          aria-label={playbackOpen ? t('chrA.timeline.hidePlayback') : t('chrA.timeline.showPlayback')}
          aria-expanded={playbackOpen}
          onClick={() => setPlaybackOpen((open) => !open)}
          title={playbackOpen ? t('chrA.timeline.hidePlayback') : t('chrA.timeline.showPlayback')}
          style={{
            ...navBtn(true),
            width: 16,
            ...(playbackOpen || playing
              ? {
                  color: cssVar('accent'),
                  background: playbackOpen
                    ? 'color-mix(in srgb, var(--gcad-accent) 14%, transparent)'
                    : 'transparent',
                }
              : {}),
          }}
        >
          <MoreVertical size={13} />
        </button>
        {playbackOpen ? (
          <>
            <button
              type="button"
              aria-label={t('timeline.rollStart')}
              onClick={jumpStart}
              disabled={waiting || count === 0 || playIndex === 0}
              title={waiting ? t('chrA.waitingForModel') : t('timeline.rollStart')}
              style={navBtn(!waiting && count > 0 && playIndex > 0)}
            >
              <SkipBack size={12} />
            </button>
            <button
              type="button"
              aria-label={t('timeline.stepBack')}
              onClick={stepBack}
              disabled={waiting || count === 0 || playIndex === 0}
              title={waiting ? t('chrA.waitingForModel') : t('timeline.stepBack')}
              style={navBtn(!waiting && count > 0 && playIndex > 0)}
            >
              <ChevronLeft size={13} />
            </button>
            <button
              type="button"
              aria-label={playing ? t('timeline.pause') : t('timeline.play')}
              aria-pressed={playing}
              onClick={togglePlay}
              disabled={waiting || count === 0}
              title={waiting ? t('chrA.waitingForModel') : playing ? t('timeline.pause') : t('timeline.play')}
              style={{
                ...navBtn(!waiting && count > 0),
                ...(playing ? { color: cssVar('accent') } : {}),
              }}
            >
              {playing ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <button
              type="button"
              aria-label={t('timeline.stepForward')}
              onClick={stepForward}
              disabled={waiting || count === 0 || playIndex >= count}
              title={waiting ? t('chrA.waitingForModel') : t('timeline.stepForward')}
              style={navBtn(!waiting && count > 0 && playIndex < count)}
            >
              <ChevronRight size={13} />
            </button>
            <button
              type="button"
              aria-label={t('timeline.rollEnd')}
              onClick={jumpEnd}
              disabled={waiting || count === 0 || playIndex >= count}
              title={waiting ? t('chrA.waitingForModel') : t('timeline.rollEnd')}
              style={navBtn(!waiting && count > 0 && playIndex < count)}
            >
              <SkipForward size={12} />
            </button>
          </>
        ) : null}
      </div>
      <div style={{ width: 1, height: 16, background: cssVar('divider'), margin: '0 2px', flex: 'none' }} />
      <RebuildButton />
      <div style={{ width: 1, height: 16, background: cssVar('divider'), margin: '0 2px', flex: 'none' }} />
      <div
        style={{
          flex: '1 1 auto',
          minWidth: 0,
          height: '100%',
          position: 'relative',
        }}
      >
      {thumb ? (
        <div
          ref={trackRef}
          role="scrollbar"
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={Math.max(0, metrics.scrollWidth - metrics.clientWidth)}
          aria-valuenow={Math.round(metrics.scrollLeft)}
          aria-label={t('chrA.timeline.scroll')}
          title={t('chrA.timeline.dragScroll')}
          onPointerDown={(event) => {
            if (event.target !== event.currentTarget) return;
            scrollFromTrackX(event.clientX);
          }}
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: -TIMELINE_THUMB_PX,
            height: TIMELINE_THUMB_PX,
            zIndex: 2,
            cursor: 'pointer',
          }}
        >
          <div
            className="gcad-timeline-thumb"
            onPointerDown={onThumbDown}
            onPointerMove={onThumbMove}
            onPointerUp={onThumbUp}
            onPointerCancel={onThumbUp}
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: thumb.left,
              width: thumb.width,
              borderRadius: 999,
            }}
          />
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className="gcad-timeline-scroll"
        data-chrome-scroll="timeline"
        onScroll={() => {
          if (reorderPending.current && !reorderPending.current.active) {
            clearPendingReorder();
          }
        }}
        style={{
          height: '100%',
          minWidth: 0,
          overflowX: 'auto',
          overflowY: 'hidden',
          overscrollBehavior: 'contain',
          touchAction: 'pan-x',
          scrollbarWidth: 'none',
        }}
      >
      <div
        ref={rowRef}
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          height: '100%',
          minWidth: Math.max(SLOT, count * SLOT + 8),
        }}
      >
        {document.features.map((feature, index) => {
          const rolled = document.rollbackIndex !== null && index >= document.rollbackIndex;
          const hidden = feature.visible === false;
          const eligibleForMirror =
            mirrorPickingFeatures &&
            isEligibleMirrorFeature(feature, index, document.rollbackIndex, mirrorEditingId);
          const selected = mirrorPickingFeatures
            ? mirrorFeatureIds.includes(feature.id)
            : selectedId === feature.id;
          const report = reports.find((item) => item.id === feature.id);
          const displayName = tDefaultName(feature.name);
          return (
            <button
              key={feature.id}
              type="button"
              data-feature-id={feature.id}
              data-highlighted={selected ? 'true' : undefined}
              aria-label={displayName}
              aria-pressed={selected}
              title={
                feature.type !== 'sketch' && hidden
                  ? t('chrA.timeline.featureHidden', { name: displayName })
                  : report?.statusMessage
                    ? `${displayName}: ${report.statusMessage}`
                    : eligibleForMirror
                      ? t('chrA.timeline.featureMirrorToggle', { name: displayName })
                      : displayName
              }
              onMouseEnter={() => {
                if (eligibleForMirror) {
                  useMirrorStore.getState().setHoveredFeature(feature.id);
                } else {
                  hover(feature.id);
                }
              }}
              onMouseLeave={() => {
                if (pluginPickingFeatures && pluginPickInputId) {
                  usePluginToolStore.getState().toggleFeature(pluginPickInputId, feature.id);
                  return;
                }
                if (mirrorPickingFeatures) {
                  useMirrorStore.getState().setHoveredFeature(null);
                } else {
                  hover(null);
                }
              }}
              onPointerDown={(event) => onFeaturePointerDown(event, feature, index)}
              onPointerMove={onFeaturePointerMove}
              onPointerUp={onFeaturePointerUp}
              onPointerCancel={onFeaturePointerCancel}
              onClick={() => {
                if (suppressClickRef.current) return;
                if (waiting) return;
                if (pluginPickingFeatures && pluginPickInputId) {
                  usePluginToolStore.getState().toggleFeature(pluginPickInputId, feature.id);
                  return;
                }
                if (mirrorPickingFeatures) {
                  if (eligibleForMirror) {
                    useMirrorStore.getState().toggleFeaturePick(feature.id);
                  } else {
                    useMirrorStore
                      .getState()
                      .setError(t('chrA.timeline.cannotMirror', { name: feature.name }));
                  }
                  return;
                }
                select(feature.id);
              }}
              onDoubleClick={() => {
                if (waiting || mirrorPickingFeatures) return;
                if (feature.type === 'sketch') editSketch(feature.id);
                else {
                  useSelectionStore.getState().clearFeature();
                  useSelectionStore.getState().hoverFeature(null);
                  toolForFeature(feature.type)?.edit?.(feature);
                }
              }}
              style={{
                width: 24,
                height: 24,
                margin: '0 2px',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 4,
                cursor: reorderDrag?.id === feature.id ? 'grabbing' : 'pointer',
                flex: 'none',
                color:
                  report?.status === 'error'
                    ? cssVar('danger')
                    : selected
                      ? cssVar('accent')
                      : rolled
                        ? cssVar('text-disabled')
                        : (() => {
                            const resolvedTool =
                              feature.type === 'plugin.feature' && typeof feature.params?.pluginId === 'string'
                                ? sketchTools().find(
                                    (t) =>
                                      t.id === feature.params.pluginId ||
                                      t.id === `plugin:${feature.params.pluginId}`,
                                  ) ?? toolForFeature(feature.type)
                                : toolForFeature(feature.type);
                            const isPrim =
                              feature.type === 'plugin.feature' ||
                              (resolvedTool ? toolFamily(resolvedTool) === 'primitives' : false);
                            return isPrim ? cssVar('palette-primitives') : cssVar('text');
                          })(),
                background: selected
                  ? cssVar('accent-soft')
                  : (() => {
                      const resolvedTool =
                        feature.type === 'plugin.feature' && typeof feature.params?.pluginId === 'string'
                          ? sketchTools().find(
                              (t) =>
                                t.id === feature.params.pluginId ||
                                t.id === `plugin:${feature.params.pluginId}`,
                            ) ?? toolForFeature(feature.type)
                          : toolForFeature(feature.type);
                      const isPrim =
                        feature.type === 'plugin.feature' ||
                        (resolvedTool ? toolFamily(resolvedTool) === 'primitives' : false);
                      return isPrim
                        ? `color-mix(in srgb, ${cssVar('palette-primitives')} 11%, ${cssVar('section-bg')})`
                        : cssVar('section-bg');
                    })(),
                border: `1px solid ${
                  report?.status === 'error'
                    ? cssVar('danger-border')
                    : selected
                      ? cssVar('accent')
                      : (() => {
                          const resolvedTool =
                            feature.type === 'plugin.feature' && typeof feature.params?.pluginId === 'string'
                              ? sketchTools().find(
                                  (t) =>
                                    t.id === feature.params.pluginId ||
                                    t.id === `plugin:${feature.params.pluginId}`,
                                ) ?? toolForFeature(feature.type)
                              : toolForFeature(feature.type);
                          const isPrim =
                            feature.type === 'plugin.feature' ||
                            (resolvedTool ? toolFamily(resolvedTool) === 'primitives' : false);
                          return isPrim
                            ? `color-mix(in srgb, ${cssVar('palette-primitives')} 32%, ${cssVar('border')})`
                            : cssVar('border');
                        })()
                }`,
                boxShadow: selected
                  ? `0 0 0 1px ${cssVar('accent')}, 0 0 10px 1px ${cssVar('accent-border-strong')}`
                  : undefined,
                opacity:
                  reorderDrag?.id === feature.id
                    ? 0.45
                    : rolled || (hidden && feature.type !== 'sketch')
                      ? 0.4
                      : 1,
                transition: 'box-shadow 120ms ease, border-color 120ms ease, background 120ms ease',
              }}
            >
              {feature.type === 'sketch' ? (
                <SketchMark />
              ) : (
                <span
                  className="gcad-timeline-icon"
                  style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  {(() => {
                    const resolvedTool =
                      feature.type === 'plugin.feature' && typeof feature.params?.pluginId === 'string'
                        ? sketchTools().find(
                            (t) =>
                              t.id === feature.params.pluginId ||
                              t.id === `plugin:${feature.params.pluginId}`,
                          ) ?? toolForFeature(feature.type)
                        : toolForFeature(feature.type);
                    return (
                      resolvedTool?.icon ??
                      (feature.type.startsWith('construction.') ? (
                        <ConstructionMark size={13} />
                      ) : (
                        <Box size={13} />
                      ))
                    );
                  })()}
                </span>
              )}
            </button>
          );
        })}
        {reorderDrag ? (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: reorderDrag.dropSlot * SLOT - 1,
              top: 3,
              bottom: 3,
              width: 2.5,
              borderRadius: 2,
              background: reorderDrag.valid ? cssVar('accent') : cssVar('danger'),
              boxShadow: reorderDrag.valid
                ? `0 0 8px ${cssVar('accent-border-strong')}`
                : `0 0 8px ${cssVar('danger-border')}`,
              pointerEvents: 'none',
              zIndex: 6,
            }}
          />
        ) : null}
        <div
          role="slider"
          aria-label={t('chrA.timeline.playhead')}
          aria-valuemin={0}
          aria-valuemax={count}
          aria-valuenow={playIndex}
          title={t('chrA.timeline.dragRoll')}
          onPointerDown={onPlayDown}
          onPointerMove={onPlayMove}
          onPointerUp={onPlayUp}
          style={{
            position: 'absolute',
            left: playIndex * SLOT - 6,
            top: 3,
            bottom: 3,
            width: 12,
            cursor: 'ew-resize',
            display: 'flex',
            justifyContent: 'center',
            touchAction: 'none',
          }}
        >
          <div
            style={{
              width: 2,
              borderRadius: 1,
              background: cssVar('timeline-playhead'),
              boxShadow: '0 0 0 1px rgba(0,0,0,0.4)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: -1,
              left: 2,
              borderLeft: '4px solid transparent',
              borderRight: '4px solid transparent',
              borderTop: `5px solid ${cssVar('timeline-playhead')}`,
            }}
          />
        </div>
      </div>
      </div>
      </div>
      {reorderDrag && !reorderDrag.valid && reorderDrag.reason ? (
        <div
          role="status"
          style={{
            position: 'fixed',
            left: '50%',
            bottom: TIMELINE_BOTTOM + TIMELINE_HEIGHT_PX + 8,
            transform: 'translateX(-50%)',
            padding: '4px 10px',
            borderRadius: 6,
            background: cssVar('surface-solid'),
            border: `1px solid ${cssVar('danger-border')}`,
            color: cssVar('danger'),
            fontSize: 11,
            fontWeight: 500,
            boxShadow: cssVar('shadow'),
            pointerEvents: 'none',
            zIndex: 80,
            whiteSpace: 'nowrap',
          }}
        >
          {reorderDrag.reason}
        </div>
      ) : null}
      {menu && menuFeature ? (
        <FeatureMenu feature={menuFeature} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />
      ) : null}
    </div>
  );
};

function navBtn(on: boolean): React.CSSProperties {
  return {
    width: 20,
    height: 22,
    padding: 0,
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 4,
    border: 'none',
    background: 'transparent',
    color: cssVar('text-muted'),
    opacity: on ? 1 : 0.35,
    cursor: on ? 'pointer' : 'default',
  };
}
