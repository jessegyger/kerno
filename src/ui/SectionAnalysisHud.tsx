import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { resolveDocumentConstructionPlanes } from '../construction/planes';
import { useDocumentStore } from '../core/commands/store';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import { PLANE_FRAME } from '../viewport/planes';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import { QuickPlaneButton, launchQuickPlane } from './QuickPlaneButton';
import {
  HudActions,
  HudField,
  HudPair,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

type OriginPlaneId = 'xy' | 'xz' | 'yz';

function matchingOriginPlane(
  origin: [number, number, number] | null,
  normal: [number, number, number] | null,
): OriginPlaneId | null {
  if (!origin || !normal) return null;
  if (Math.hypot(origin[0], origin[1], origin[2]) > 1e-4) return null;
  const len = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / len;
  const ny = normal[1] / len;
  const nz = normal[2] / len;
  for (const id of ['xy', 'xz', 'yz'] as const) {
    const pn = PLANE_FRAME[id].normal;
    if (Math.abs(nx * pn.x + ny * pn.y + nz * pn.z) > 0.999) return id;
  }
  return null;
}

export function SectionAnalysisHud() {
  const active = useSectionAnalysisStore((s) => s.active);
  const editingId = useSectionAnalysisStore((s) => s.editingId);
  const origin = useSectionAnalysisStore((s) => s.origin);
  const normal = useSectionAnalysisStore((s) => s.normal);
  const offset = useSectionAnalysisStore((s) => s.offset);
  const offsetTyped = useSectionAnalysisStore((s) => s.offsetTyped);
  const flipped = useSectionAnalysisStore((s) => s.flipped);
  const error = useSectionAnalysisStore((s) => s.error);
  const setWorldPlane = useSectionAnalysisStore((s) => s.setWorldPlane);
  const setOffset = useSectionAnalysisStore((s) => s.setOffset);
  const flip = useSectionAnalysisStore((s) => s.flip);
  const commit = useSectionAnalysisStore((s) => s.commit);
  const close = useSectionAnalysisStore((s) => s.close);

  const offsetRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);

  const hasPlane = Boolean(origin && normal);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('section-offset', () => offsetRef.current);
  }, [active]);

  useLayoutEffect(() => {
    if (!active || !hasPlane || offsetTyped) return;
    autoFocusSelect(offsetRef.current);
  }, [active, hasPlane, offset, offsetTyped]);

  if (!active) return null;

  const activeOriginPlane = matchingOriginPlane(origin, normal);
  const canQuickPlane = !editingId;

  const clearPlane = () => {
    useSectionAnalysisStore.setState({
      origin: null,
      normal: null,
      offset: '0',
      offsetTyped: false,
      flipped: false,
      arrowAtClick: false,
      error: null,
    });
  };

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const cur = useSectionAnalysisStore.getState();
    const snapshot = {
      origin: cur.origin ? ([...cur.origin] as [number, number, number]) : null,
      normal: cur.normal ? ([...cur.normal] as [number, number, number]) : null,
      offset: cur.offset,
      flipped: cur.flipped,
      arrowAtClick: cur.arrowAtClick,
    };
    launchQuickPlane(kind, 'Section Analysis', (planeId) => {
      const store = useSectionAnalysisStore.getState();
      store.open();
      if (planeId) {
        const resolved = resolveDocumentConstructionPlanes(
          useDocumentStore.getState().document,
        ).find((p) => p.id === planeId);
        if (resolved) {
          useSectionAnalysisStore.getState().setPlane(resolved.origin, resolved.normal);
          return;
        }
      }
      useSectionAnalysisStore.setState({
        active: true,
        origin: snapshot.origin,
        normal: snapshot.normal,
        offset: snapshot.offset,
        flipped: snapshot.flipped,
        arrowAtClick: snapshot.arrowAtClick,
        error: null,
      });
    });
  };

  return (
    <ToolHudShell
      category="analysis"
      toolId="sectionAnalysis"
      title={editingId ? 'Edit Section' : 'Section Analysis'}
      verticalWidth={286}
      onReset={
        editingId
          ? () => useSectionAnalysisStore.setState({ offset: '0', offsetTyped: false, flipped: false, error: null })
          : clearPlane
      }
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel section analysis"
      error={error}
    >
      <SectionAnalysisHudBody
        editingId={editingId}
        hasPlane={hasPlane}
        activeOriginPlane={activeOriginPlane}
        canQuickPlane={canQuickPlane}
        offset={offset}
        flipped={flipped}
        hot={hot}
        offsetRef={offsetRef}
        setHot={setHot}
        setWorldPlane={setWorldPlane}
        clearPlane={clearPlane}
        onQuickPlane={handleQuickPlane}
        setOffset={setOffset}
        flip={flip}
      />
    </ToolHudShell>
  );
}

function SectionAnalysisHudBody({
  editingId,
  hasPlane,
  activeOriginPlane,
  canQuickPlane,
  offset,
  flipped,
  hot,
  offsetRef,
  setHot,
  setWorldPlane,
  clearPlane,
  onQuickPlane,
  setOffset,
  flip,
}: {
  editingId: string | null;
  hasPlane: boolean;
  activeOriginPlane: OriginPlaneId | null;
  canQuickPlane: boolean;
  offset: string;
  flipped: boolean;
  hot: boolean;
  offsetRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  setWorldPlane: (plane: OriginPlaneId) => void;
  clearPlane: () => void;
  onQuickPlane: (kind: Parameters<typeof launchQuickPlane>[0]) => void;
  setOffset: (value: string, source: 'type' | 'drag') => void;
  flip: () => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const planeLabel = !hasPlane
    ? 'Pick face or plane'
    : activeOriginPlane
      ? `${activeOriginPlane.toUpperCase()} Plane`
      : 'Section Plane';

  const stepRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel="Section plane selection">
          <span
            data-step-state={hasPlane ? 'done' : 'active'}
            style={hudStepSegmentStateStyle('analysis', !hasPlane, hasPlane, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={hasPlane ? undefined : undefined}
              style={hudStepHitStateBtnStyle('analysis', !hasPlane, hasPlane)}
              title={
                hasPlane
                  ? 'Click any planar face or plane in the viewport to switch'
                  : 'Click a planar face, construction plane, or origin plane'
              }
            >
              <HudStepBadge step={1} active={!hasPlane} done={hasPlane} category="analysis" />
              <span style={hudStepTextStyle}>{planeLabel}</span>
            </button>
            {hasPlane && !editingId ? (
              <button
                type="button"
                aria-label="Clear section plane"
                title="Clear section plane"
                onMouseDown={(event) => event.preventDefault()}
                onClick={clearPlane}
                style={stepClearBtnStyle}
              >
                ×
              </button>
            ) : null}
          </span>
        </HudSteps>
      </div>
      {canQuickPlane ? (
        <QuickPlaneButton
          toolLabel="Section Analysis"
          onLaunch={onQuickPlane}
          title="Create a construction plane and cut along it"
        />
      ) : null}
    </HudPair>
  );

  return (
    <>
      {isVertical || isPhoneHorizontal ? (
        stepRow
      ) : (
        <HudField label="Plane" hideLabelInHorizontal>
          {stepRow}
        </HudField>
      )}

      <HudSegmented connected ariaLabel="Origin plane">
        {(['xy', 'xz', 'yz'] as const).map((planeId) => {
          const active = activeOriginPlane === planeId;
          return (
            <button
              key={planeId}
              type="button"
              aria-pressed={active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setWorldPlane(planeId)}
              style={{
                ...hudModeBtnStyle('analysis', active),
                height: isVertical ? 30 : 26,
                padding: '0 8px',
                fontSize: 11,
              }}
              title={`Cut along ${planeId.toUpperCase()} origin plane`}
            >
              {planeId.toUpperCase()}
            </button>
          );
        })}
      </HudSegmented>

      {hasPlane ? (
        <HudField label="Offset" hideLabelInHorizontal>
          <HudPair gap={5} fullWidthInVertical>
            <label
              style={{
                ...adaptiveFieldBoxStyle('analysis', hot, layout),
                ...(isVertical ? { flex: '1 1 0%', minWidth: 0 } : null),
              }}
            >
              <VariableOfferInput
                ref={offsetRef}
                value={offset.replace(/mm$/i, '')}
                placeholder="0"
                aria-label="Section plane offset in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setOffset(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 58, offset.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>

            <button
              type="button"
              aria-pressed={flipped}
              onMouseDown={(event) => event.preventDefault()}
              onClick={flip}
              style={{
                ...adaptiveModeBtnStyle('analysis', flipped, layout),
                flex: '0 0 auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
              title="Flip which side of the cut is hidden"
            >
              <ArrowLeftRight size={13} />
              <span>Flip</span>
            </button>
          </HudPair>
        </HudField>
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={!hasPlane}
          style={hudCommitBtnStyle('analysis', !hasPlane)}
          title="Save section analysis (Enter)"
        >
          {editingId ? 'Save' : 'Apply'}
        </button>
      </HudActions>
    </>
  );
}

const stepClearBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 13,
  lineHeight: 1,
  padding: '0 6px 0 2px',
  cursor: 'pointer',
  flexShrink: 0,
};
