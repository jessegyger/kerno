import React, { useLayoutEffect, useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useT } from '../i18n';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { useKernelStore } from '../kernel/client';
import { useMeasureStore } from '../measure/measureSession';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useSelectionStore } from '../session/selection';
import { useSettingsStore } from './settingsStore';
import { useToolbarStore } from './toolbarStore';
import { cssVar } from './theme';
import {
  computeEdgeSelectionReadout,
  type EdgeReadoutSummary,
} from './selectionReadoutMath';

/** Shared ultra-compact pill used in both Top-Center mode and Quick Actions mode. */
export const EdgeReadoutPill: React.FC<{
  summary: EdgeReadoutSummary;
  compact?: boolean;
}> = ({ summary, compact = false }) => {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(summary.copyValue).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1100);
      });
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      onMouseDown={(e) => e.preventDefault()}
      title={t('ws.readout.clickToCopy', { title: summary.title })}
      data-testid="edge-selection-readout"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: compact ? 20 : 22,
        padding: '0 7px',
        borderRadius: 6,
        border: `1px solid ${cssVar('border-strong')}`,
        background: cssVar('chrome'),
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        boxShadow: '0 2px 8px rgba(0, 0, 0, 0.22)',
        color: cssVar('text'),
        fontSize: 10.5,
        lineHeight: 1,
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontVariantNumeric: 'tabular-nums',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {copied ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: '#86efac', fontWeight: 600 }}>
          <Check size={10} />
          <span>{t('common.copied')}</span>
        </span>
      ) : (
        summary.segments.map((seg, idx) => (
          <span
            key={`${seg.label}_${idx}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              paddingLeft: idx > 0 ? 5 : 0,
              borderLeft: idx > 0 ? `1px solid ${cssVar('border')}` : 'none',
            }}
          >
            {seg.label ? (
              <span style={{ color: cssVar('text-muted'), fontSize: 10, fontWeight: 600 }}>
                {seg.label}
              </span>
            ) : null}
            <span
              style={{
                fontWeight: 600,
                color: cssVar('text'),
              }}
            >
              {seg.value}
            </span>
          </span>
        ))
      )}
    </button>
  );
};

/**
 * Measures the bottom edge of any visible top-center toolbar / Fusion ribbon / docked bar
 * so the top-center readout sits cleanly 8 px below it and is never covered.
 */
function measureTopCenterToolbarBottom(): number {
  if (typeof document === 'undefined' || typeof window === 'undefined') return 10;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const centerX = vw * 0.5;
  let maxBottom = 0;

  const candidates = document.querySelectorAll<HTMLElement>(
    '[role="toolbar"], [data-toolbar-dock="top"]',
  );
  for (const el of candidates) {
    if (el.hasAttribute('data-quick-actions')) continue;
    const aria = el.getAttribute('aria-label') ?? '';
    if (aria === 'Quick actions' || aria === 'Start sketching') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    // Ignore toolbars docked in the bottom half of the screen
    if (r.top > vh * 0.45) continue;
    // Only clear toolbars that overlap the top-center pill band
    if (r.right < centerX - 90 || r.left > centerX + 90) continue;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
  }

  return maxBottom > 0 ? Math.round(maxBottom + 8) : 10;
}

/**
 * Top-center compact measurement readout shown when `edgeReadout === 'top-center'`
 * and one or more edges, lines, circles, arcs, or splines are selected.
 */
export const SelectionReadout: React.FC = () => {
  const edgeReadout = useSettingsStore((s) => s.edgeReadout);
  const settingsOpen = useSettingsStore((s) => s.open);
  const displayUnit = useSettingsStore((s) => s.displayUnit);
  const workflowPreset = useToolbarStore((s) => s.workflowPreset);
  const toolbars = useToolbarStore((s) => s.toolbars);
  const assetsOpen = useAssetStore((s) => s.open);
  const fusionLibraryOpen = useFusionLibraryStore((s) => s.open);
  const printActive = usePrintStore((s) => s.active);
  const measureActive = useMeasureStore((s) => s.active);
  const items = useSelectionStore((s) => s.items);
  const doc = useDocumentStore((s) => s.document);
  const solids = useKernelStore((s) => s.solids);
  const [topPx, setTopPx] = useState(58);

  const summary = useMemo(() => {
    void displayUnit;
    if (
      edgeReadout !== 'top-center' ||
      measureActive ||
      settingsOpen ||
      assetsOpen ||
      fusionLibraryOpen ||
      printActive ||
      items.length === 0
    ) {
      return null;
    }
    return computeEdgeSelectionReadout(items, doc, solids);
  }, [
    edgeReadout,
    measureActive,
    settingsOpen,
    assetsOpen,
    fusionLibraryOpen,
    printActive,
    items,
    doc,
    solids,
    displayUnit,
  ]);

  useLayoutEffect(() => {
    if (!summary) return;
    const sync = () => setTopPx(measureTopCenterToolbarBottom());
    sync();
    const raf = window.requestAnimationFrame(sync);
    window.addEventListener('resize', sync);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', sync);
    };
  }, [summary, workflowPreset, toolbars]);

  if (!summary) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: topPx,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 65,
        pointerEvents: 'auto',
      }}
    >
      <EdgeReadoutPill summary={summary} />
    </div>
  );
};
